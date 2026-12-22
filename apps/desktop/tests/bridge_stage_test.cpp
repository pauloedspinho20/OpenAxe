#include <nlohmann/json.hpp>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>

#include "bridge.h"

// Gapless staged switching through the desktop bridge (issue #367): the
// staged lifecycle (begin -> build with "stage":true -> commit -> adopted
// bookkeeping), discard, error paths, and the no-suspend property (no audio
// stream is ever opened here - if staging suspended audio the way live
// mutations do, these calls would hit the suspend-timeout path; they don't).
//
// loadModel is deliberately not exercised (it opens a native modal dialog).

static int g_failures = 0;

#define CHECK(cond)                                      \
  do {                                                   \
    if (!(cond)) {                                       \
      std::fprintf(stderr, "CHECK failed: %s (%s:%d)\n", \
                   #cond, __FILE__, __LINE__);           \
      ++g_failures;                                      \
    }                                                    \
  } while (0)

namespace {

nlohmann::json Parse(const std::string& s) {
  const auto j = nlohmann::json::parse(s, nullptr, false);
  CHECK(!j.is_discarded());
  return j.is_discarded() ? nlohmann::json() : j;
}

const char* Arr(const char* obj) { return obj; }

nlohmann::json Call(openaxe_desktop::StudioBridge& bridge,
                    std::string (openaxe_desktop::StudioBridge::*handler)(const std::string&),
                    const char* req) {
  return Parse((bridge.*handler)(Arr(req)));
}

}  // namespace

// Full lifecycle: live rig with one block, stage a different rig, commit,
// and the live bookkeeping now describes the staged rig (same js ids, new
// core graph) while the old blocks are gone.
static void TestStageLifecycleAdoptsBookkeeping() {
  openaxe_desktop::StudioBridge bridge;
  using H = std::string (openaxe_desktop::StudioBridge::*)(const std::string&);

  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleAddBlock),
             R"([{"kind":"delay","row":0,"col":0,"id":"d1"}])")["ok"] == true);

  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageBegin), "")["ok"] ==
        true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleAddBlock),
             R"([{"kind":"eq","row":0,"col":0,"id":"e1","stage":true}])")["ok"] == true);
  // The live graph is untouched by the staged build.
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleBlockInfo),
             R"([{"blockId":"e1"}])")["ok"] == false);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleBlockInfo),
             R"([{"blockId":"e1","stage":true}])")["ok"] == true);
  // Staged param write lands on the staged engine.
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleSetParam),
             R"([{"blockId":"e1","key":"band0_gain","value":3.0,"stage":true}])")["ok"] ==
        true);
  auto got = Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleGetParam),
                  R"([{"blockId":"e1","key":"band0_gain","stage":true}])");
  CHECK(got["ok"] == true);

  auto commit = Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageCommit),
                     R"([{"fadeMs":5,"drainMs":20}])");
  CHECK(commit["ok"] == true);

  // Adopted: the staged block is now live, the old live block is gone.
  auto info = Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleBlockInfo),
                   R"([{"blockId":"e1"}])");
  CHECK(info["ok"] == true && info["kind"] == "eq");
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleBlockInfo),
             R"([{"blockId":"d1"}])")["ok"] == false);
  auto blocks = Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleListBlocks), "");
  CHECK(blocks.is_array() && blocks.size() == 1 && blocks[0]["id"] == "e1");
}

// Staged connect resolves against the staged maps, and staged edges ride the
// commit into the live bookkeeping.
static void TestStagedConnectCommitsEdges() {
  openaxe_desktop::StudioBridge bridge;
  using H = std::string (openaxe_desktop::StudioBridge::*)(const std::string&);

  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageBegin), "")["ok"] ==
        true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleAddBlock),
             R"([{"kind":"mixer","row":0,"col":1,"id":"m1","stage":true}])")["ok"] == true);
  auto connect = Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleConnect),
                      R"([{"fromId":-1,"fromPort":0,"toId":"m1","toPort":0,"id":"e1","stage":true}])");
  CHECK(connect["ok"] == true);
  // Unknown staged block rejects cleanly.
  auto bad = Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleConnect),
                  R"([{"fromId":-1,"fromPort":0,"toId":"nope","toPort":0,"stage":true}])");
  CHECK(bad["ok"] == false);

  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageCommit),
             R"([{"fadeMs":5,"drainMs":20}])")["ok"] == true);
  auto edges = Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleListEdges), "");
  CHECK(edges.is_array() && edges.size() == 1 && edges[0]["id"] == "e1");
}

// Preset scenes (issue #712): writing another scene leaves the playing one alone,
// for the live and the staged graph, and the commit brings all eight along.
static void TestScenes() {
  openaxe_desktop::StudioBridge bridge;
  using B = openaxe_desktop::StudioBridge;
  using H = std::string (B::*)(const std::string&);
  const auto call = [&](H handler, const std::string& args) { return Call(bridge, handler, args.c_str()); };
  for (const std::string stage : {"false", "true"}) {
    const std::string tail = ",\"stage\":" + stage + "}]";
    if (stage == "true") CHECK(call(&B::HandleStageBegin, "")["ok"] == true);
    CHECK(call(&B::HandleScenes, "[{\"op\":\"recall\",\"scene\":1" + tail)["ok"] == false);
    const auto on = call(&B::HandleScenes, "[{\"op\":\"enable\"" + tail);
    CHECK(on["ok"] == true && on["current"] == 0 && on["levels"].size() == 8);
    for (const std::string kind : {"delay", "reverb"}) {
      CHECK(call(&B::HandleAddBlock, "[{\"kind\":\"" + kind + "\",\"row\":0,\"col\":" +
                                         (kind == "delay" ? "0" : "1") + ",\"id\":\"" + kind + "\"" + tail)["ok"] == true);
    }
    const auto feedback = [&] {
      return call(&B::HandleGetParam, "[{\"blockId\":\"delay\",\"key\":\"feedback\"" + tail)["value"].get<float>();
    };
    const float before = feedback();
    CHECK(call(&B::HandleScenes, "[{\"op\":\"write\",\"scene\":2,\"writes\":["
                                 "{\"method\":\"setDelayModel\",\"blockId\":\"delay\",\"model\":\"tape\"},"
                                 "{\"method\":\"setParam\",\"blockId\":\"delay\",\"key\":\"feedback\",\"value\":0.125},"
                                 "{\"method\":\"setReverbAlgorithm\",\"blockId\":\"reverb\",\"algorithm\":\"plate\"},"
                                 "{\"method\":\"setBypass\",\"blockId\":\"delay\",\"bypassed\":false},"
                                 "{\"method\":\"removeBlock\",\"blockId\":\"delay\"}]" + tail)["ok"] == true);
    CHECK(feedback() == before);
    CHECK(call(&B::HandleScenes, "[{\"op\":\"recall\",\"scene\":2" + tail)["ok"] == true);
    CHECK(feedback() == 0.125f);
    CHECK(call(&B::HandleScenes, "[{\"op\":\"setLevel\",\"scene\":2,\"level\":0.5" + tail)["ok"] == true);
    CHECK(call(&B::HandleScenes, "[{\"op\":\"recall\",\"scene\":8" + tail)["ok"] == false);
  }
  CHECK(call(&B::HandleStageCommit, R"([{"fadeMs":5,"drainMs":20}])")["ok"] == true);
  const auto on = call(&B::HandleScenes, R"([{"op":"enable"}])");
  CHECK(on["current"] == 2 && on["levels"][2] == 0.5f);
}

// Discarding abandons the staged build; the live rig is untouched and a fresh
// stage works afterwards.
static void TestStageDiscard() {
  openaxe_desktop::StudioBridge bridge;
  using H = std::string (openaxe_desktop::StudioBridge::*)(const std::string&);

  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleAddBlock),
             R"([{"kind":"delay","row":0,"col":0,"id":"d1"}])")["ok"] == true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageBegin), "")["ok"] ==
        true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleAddBlock),
             R"([{"kind":"eq","row":0,"col":0,"id":"e1","stage":true}])")["ok"] == true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageDiscard),
             "")["ok"] == true);

  // Staged maps are gone; the live block survived.
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleBlockInfo),
             R"([{"blockId":"e1","stage":true}])")["ok"] == false);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleBlockInfo),
             R"([{"blockId":"d1"}])")["ok"] == true);

  // Committing with nothing staged fails cleanly.
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageCommit),
             R"([{"fadeMs":5,"drainMs":20}])")["ok"] == false);

  // A fresh stage still works afterwards.
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageBegin), "")["ok"] ==
        true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleAddBlock),
             R"([{"kind":"eq","row":0,"col":0,"id":"e1","stage":true}])")["ok"] == true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageCommit),
             R"([{"fadeMs":5,"drainMs":20}])")["ok"] == true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleBlockInfo),
             R"([{"blockId":"e1"}])")["ok"] == true);
}

// Staged mutations with no staged graph open fail cleanly (never a crash),
// and stageBegin twice abandons the first stage.
static void TestStagedWithoutBegin() {
  openaxe_desktop::StudioBridge bridge;
  using H = std::string (openaxe_desktop::StudioBridge::*)(const std::string&);

  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleAddBlock),
             R"([{"kind":"eq","row":0,"col":0,"id":"e1","stage":true}])")["ok"] == false);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleSetParam),
             R"([{"blockId":"e1","key":"band0_gain","value":1.0,"stage":true}])")["ok"] ==
        false);

  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageBegin), "")["ok"] ==
        true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleAddBlock),
             R"([{"kind":"eq","row":0,"col":0,"id":"abandoned","stage":true}])")["ok"] == true);
  // Second begin drops the first staged build.
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageBegin), "")["ok"] ==
        true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleBlockInfo),
             R"([{"blockId":"abandoned","stage":true}])")["ok"] == false);
}

// A second commit while the first is still unpublished reports busy (no audio
// stream runs here, so the first commit is never picked up by process()).
static void TestCommitWhileUnpickedIsBusy() {
  openaxe_desktop::StudioBridge bridge;
  using H = std::string (openaxe_desktop::StudioBridge::*)(const std::string&);

  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageBegin), "")["ok"] ==
        true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleAddBlock),
             R"([{"kind":"eq","row":0,"col":0,"id":"e1","stage":true}])")["ok"] == true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageCommit),
             R"([{"fadeMs":5,"drainMs":20}])")["ok"] == true);

  // The staged handle is consumed, so begin a new stage and try to commit it
  // while the first commit is still unpublished (no process() call picks it
  // up without a running stream).
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageBegin), "")["ok"] ==
        true);
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleAddBlock),
             R"([{"kind":"delay","row":0,"col":0,"id":"d1","stage":true}])")["ok"] == true);
  auto second = Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageCommit),
                     R"([{"fadeMs":5,"drainMs":20}])");
  CHECK(second["ok"] == false && second["busy"] == true);
  // The staged build survives the busy reply - discarding still works.
  CHECK(Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleStageDiscard),
             "")["ok"] == true);
}

// switchActive reflects the core with no stream running (no switch in
// flight -> inactive).
static void TestSwitchActive() {
  openaxe_desktop::StudioBridge bridge;
  using H = std::string (openaxe_desktop::StudioBridge::*)(const std::string&);
  auto r = Call(bridge, static_cast<H>(&openaxe_desktop::StudioBridge::HandleSwitchActive), "");
  CHECK(r["ok"] == true && r["active"] == false);
}

#if !defined(_WIN32)
// Local NAM CLI training against a fake `nam-full` (OPENAXE_NAM_CLI): checks
// the configs and invocation the bridge produces, and the retry with the
// legacy WaveNet schema when an older trainer rejects the `head` object.
static nlohmann::json RunFakeCliTrain(openaxe_desktop::StudioBridge& bridge) {
  const auto model = [](const char* head_key, const nlohmann::json& head) {
    nlohmann::json layer = {{"channels", 4}};
    layer[head_key] = head;
    nlohmann::json net = {{"name", "WaveNet"}};
    net["config"] = {{"layers_configs", nlohmann::json::array({layer})}};
    return nlohmann::json{{"net", net}};
  };
  nlohmann::json args = {{"op", "cliTrain"},
                         {"inputWavBase64", "UklGRg=="},
                         {"outputWavBase64", "UklGRg=="},
                         {"trainStop", 100000},
                         {"trainNy", 8192},
                         {"batchSize", 8},
                         {"valStart", 95000},
                         {"valStop", 120000},
                         {"epochs", 2}};
  args["modelConfig"] = model("head", {{"out_channels", 2}});
  args["legacyModelConfig"] = model("head_size", 2);
  const nlohmann::json req = nlohmann::json::array({args});
  const auto start = Parse(bridge.HandleCapture(req.dump()));
  CHECK(start["ok"] == true);
  nlohmann::json st;
  for (int i = 0; i < 200; ++i) {
    st = Parse(bridge.HandleCapture(R"([{"op":"cliStatus"}])"));
    if (st["done"] == true && st["running"] == false) break;
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
  }
  return st;
}

static void TestCliTrainWithFakeNamFull() {
  namespace fs = std::filesystem;
  const fs::path dir = fs::temp_directory_path() / "openaxe-fake-nam-cli-test";
  fs::remove_all(dir);
  fs::create_directories(dir);
  const fs::path script = dir / "nam-full";
  {
    std::ofstream f(script);
    f << R"(#!/bin/sh
[ "$5" = "--no-show" ] || { echo "missing --no-show"; exit 3; }
[ "$MPLBACKEND" = "Agg" ] || { echo "MPLBACKEND not Agg"; exit 4; }
grep -q '"require_input_pre_silence": null' "$1" || { echo "pre-silence check on"; exit 5; }
grep -q '"stop": 100000' "$1" || { echo "bad train stop"; exit 5; }
grep -q '"start": 95000' "$1" || { echo "bad val start"; exit 5; }
grep -q '"val_dataloader"' "$3" || { echo "no val_dataloader"; exit 6; }
grep -q '"batch_size": 8' "$3" || { echo "bad batch"; exit 6; }
if [ -n "$FAKE_NAM_LEGACY" ] && grep -q '"head":' "$2"; then
  echo "TypeError: __init__() got an unexpected keyword argument 'head'"; exit 1
fi
mkdir -p "$4/stamp" && echo '{"fake":true}' > "$4/stamp/model.nam"
)";
  }
  fs::permissions(script, fs::perms::owner_all);
  ::setenv("OPENAXE_NAM_CLI", script.c_str(), 1);

  openaxe_desktop::StudioBridge bridge;
  const auto info = Parse(bridge.HandleCapture(R"([{"op":"cliInfo"}])"));
  CHECK(info["available"] == true);
  CHECK(info["command"] == script.string());

  const auto st = RunFakeCliTrain(bridge);
  CHECK(st["done"] == true);
  CHECK(st["exitCode"] == 0);
  CHECK(st["namJson"].get<std::string>().find("fake") != std::string::npos);
  if (st["exitCode"] != 0) std::fprintf(stderr, "log: %s\n", st["logTail"].dump().c_str());

  ::setenv("FAKE_NAM_LEGACY", "1", 1);
  const auto legacy = RunFakeCliTrain(bridge);
  CHECK(legacy["exitCode"] == 0);
  CHECK(legacy["logTail"].get<std::string>().find("legacy WaveNet config") != std::string::npos);
  CHECK(legacy["namJson"].get<std::string>().find("fake") != std::string::npos);
  ::unsetenv("FAKE_NAM_LEGACY");

  ::setenv("OPENAXE_NAM_CLI", (dir / "missing").c_str(), 1);
  const auto missing = Parse(bridge.HandleCapture(R"([{"op":"cliInfo"}])"));
  CHECK(missing["available"] == false);
  CHECK(!missing["reason"].get<std::string>().empty());
  ::unsetenv("OPENAXE_NAM_CLI");
  fs::remove_all(dir);
}
#endif

int main() {
  TestStageLifecycleAdoptsBookkeeping();
  TestStagedConnectCommitsEdges();
  TestScenes();
  TestStageDiscard();
  TestStagedWithoutBegin();
  TestCommitWhileUnpickedIsBusy();
  TestSwitchActive();

  {
    openaxe_desktop::StudioBridge bridge;
    const auto status = Parse(bridge.HandleCapture(R"([{"op":"status"}])"));
    CHECK(status["ok"] == true);
    CHECK(status["active"] == false);
    const auto cli_info = Parse(bridge.HandleCapture(R"([{"op":"cliInfo"}])"));
    CHECK(cli_info["ok"] == true);
    CHECK(cli_info["available"].is_boolean());
    const auto cli_status = Parse(bridge.HandleCapture(R"([{"op":"cliStatus"}])"));
    CHECK(cli_status["ok"] == true);
    CHECK(cli_status["running"] == false);
    const auto collect_err = Parse(bridge.HandleCapture(R"([{"op":"collect"}])"));
    CHECK(collect_err["ok"] == false);
    const auto unknown = Parse(bridge.HandleCapture(R"([{"op":"bogus"}])"));
    CHECK(unknown["ok"] == false);
  }

#if !defined(_WIN32)
  TestCliTrainWithFakeNamFull();
#endif

  if (g_failures == 0) std::printf("bridge_stage_test: all passed\n");
  return g_failures == 0 ? 0 : 1;
}
