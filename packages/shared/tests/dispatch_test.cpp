// The shared bridge as a mobile shell drives it (issue #560): method names and
// JSON strings in, JSON strings out, on a platform with no webview, no libremidi
// and no file dialog. What each handler does is covered by apps/desktop/tests.
#include <nlohmann/json.hpp>

#include <cstdio>
#include <cstdlib>
#include <set>
#include <string>
#include <thread>
#include <vector>

#include "methods.h"
#include "platform_stub.h"

using nlohmann::json;
using openaxe_desktop::BridgeMethod;
using openaxe_desktop::BridgeMethods;
using openaxe_desktop::Dispatch;
using openaxe_desktop::StudioBridge;

#define CHECK(cond)                                                    \
  do {                                                                 \
    if (!(cond)) {                                                     \
      std::fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #cond);  \
      std::exit(1);                                                    \
    }                                                                  \
  } while (0)

namespace {

json Call(StudioBridge& bridge, const std::string& method, const json& arg = nullptr) {
  const json args = arg.is_null() ? json::array() : json::array({arg});
  return json::parse(Dispatch(bridge, "openAxe." + method, args.dump()));
}

void TestTable() {
  std::set<std::string> names;
  for (const BridgeMethod& method : BridgeMethods()) {
    CHECK(std::string(method.name).rfind("openAxe.", 0) == 0);
    CHECK(names.insert(method.name).second);
    CHECK((method.handler != nullptr) != (method.library_handler != nullptr));
  }
  CHECK(names.size() > 50);
}

void TestUnknownAndMalformed() {
  StudioBridge bridge;
  json r = Call(bridge, "noSuchMethod");
  CHECK(r["ok"] == false && r["error"] == "unknown bridge method: openAxe.noSuchMethod");
  for (const char* req : {"", "{", "null", "[null]", "[1,2]", "\"text\""}) {
    r = json::parse(Dispatch(bridge, "openAxe.addBlock", req));
    CHECK(r["ok"] == false);
  }
}

void TestEditsTheGraph() {
  StudioBridge bridge;
  const json amp = Call(bridge, "addBlock", {{"kind", "amp"}, {"row", 0}, {"col", 0}});
  const json delay = Call(bridge, "addBlock", {{"kind", "delay"}, {"row", 0}, {"col", 1}});
  CHECK(amp["ok"] == true && delay["ok"] == true);
  const std::string amp_id = amp["id"], delay_id = delay["id"];
  CHECK(Call(bridge, "connect", {{"fromId", amp_id}, {"fromPort", 0}, {"toId", delay_id}, {"toPort", 0}})["ok"] == true);
  CHECK(Call(bridge, "listBlocks").size() == 2);
  CHECK(Call(bridge, "listEdges").size() == 1);
  CHECK(Call(bridge, "moveBlock", {{"blockId", delay_id}, {"row", 1}, {"col", 3}})["ok"] == true);
  CHECK(Call(bridge, "removeBlock", {{"blockId", amp_id}})["ok"] == true);
  CHECK(Call(bridge, "listBlocks").size() == 1);
  CHECK(Call(bridge, "listEdges").empty());
}

// A mobile shell may call from several threads at once.
void TestConcurrentCalls() {
  StudioBridge bridge;
  std::vector<std::thread> threads;
  for (int row = 0; row < 4; ++row) {
    threads.emplace_back([&bridge, row] {
      for (int i = 0; i < 25; ++i) {
        const json r = Call(bridge, "addBlock", {{"kind", "delay"}, {"row", row}, {"col", 0}});
        CHECK(r["ok"] == true);
        CHECK(Call(bridge, "removeBlock", {{"blockId", r["id"]}})["ok"] == true);
      }
    });
  }
  for (std::thread& t : threads) t.join();
  CHECK(Call(bridge, "listBlocks").empty());
}

void TestPlatformHooks() {
  StudioBridge bridge;
  const std::string id = Call(bridge, "addBlock", {{"kind", "amp"}, {"row", 0}, {"col", 0}})["id"];
  platform_stub::picked_file.clear();
  json r = Call(bridge, "loadModel", {{"blockId", id}});
  CHECK(r["ok"] == false && r["canceled"] == true);
  platform_stub::picked_file = std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/wavenet.nam";
  CHECK(Call(bridge, "loadModel", {{"blockId", id}})["ok"] == true);
  CHECK(Call(bridge, "blockInfo", {{"blockId", id}})["hasModel"] == true);

  r = Call(bridge, "midiInputs");
  CHECK(r["backend"] == "stub" && r["inputs"].size() == 1);
  CHECK(r["inputs"][0]["name"] == platform_stub::midi_port);
}

}  // namespace

int main() {
  TestTable();
  TestUnknownAndMalformed();
  TestEditsTheGraph();
  TestConcurrentCalls();
  TestPlatformHooks();
  std::puts("dispatch_test: all passed");
  return 0;
}
