#include "channel_convert.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdlib>
#include <optional>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

#include "openaxe/engine.h"
#include "openaxe/grid_config.h"

namespace openaxe::state {

namespace {

using json::Value;

constexpr int kScenes = engine::kSceneCount;
constexpr int kChannels = engine::kChannelCount;

bool HasChannels(const std::string& kind) {
  return kind == "amp" || kind == "amp-cab" || kind == "pedal" || kind == "outboard" || kind == "space" ||
         kind == "cab";
}

const std::string* Text(const Value& object, std::string_view key) {
  const Value* value = object.Find(key);
  return value != nullptr ? value->AsString() : nullptr;
}

int Int(const Value& object, std::string_view key) {
  const Value* value = object.Find(key);
  return value != nullptr ? static_cast<int>(value->AsNumber(-1.0)) : -1;
}

void Remove(Value& object, std::string_view key) {
  std::erase_if(object.members(), [&](const auto& member) { return member.first == key; });
}

bool IsBlock(const Value& block) {
  const auto number = [&](const char* key) {
    const Value* value = block.Find(key);
    return value != nullptr && value->IsNumber();
  };
  return block.IsObject() && Text(block, "id") != nullptr && Text(block, "kind") != nullptr && number("row") &&
         number("col");
}

const std::string* JackBlock(const Value& edge, const char* side) {
  const Value* jack = edge.Find(side);
  return jack != nullptr && jack->IsObject() ? Text(*jack, "blockId") : nullptr;
}

void SetJackBlock(Value& edge, const char* side, const std::string& id) {
  Value jack = *edge.Find(side);
  jack.Set("blockId", Value::String(id));
  edge.Set(side, std::move(jack));
}

Value Jack(const std::string& id) {
  Value jack = Value::Object();
  jack.Set("blockId", Value::String(id));
  jack.Set("port", Value::Number(0));
  return jack;
}

// What the block has in one scene: its own fields under those of the scene.
struct Setting {
  Value content;  // a channel, without its model or IR
  std::string key;
  double gain = 1.0;  // what the block does to the level when bypassed
  bool bypassed = false;
};

Setting SettingIn(const Value& block, int scene) {
  const Value* list = block.Find("scenes");
  const auto index = static_cast<size_t>(scene);
  const Value* own = list != nullptr && index < list->items().size() ? &list->items()[index] : nullptr;
  Setting out;
  out.content = Value::Object();
  std::vector<std::pair<std::string, double>> params;
  for (const Value* source : {&block, own}) {
    if (source == nullptr) continue;
    for (const char* trim : {"inputTrim", "outputTrim"}) {
      if (const Value* value = source->Find(trim); value != nullptr) out.content.Set(trim, *value);
    }
    if (const Value* bypass = source->Find("bypass"); bypass != nullptr) out.bypassed = bypass->AsBool(out.bypassed);
    const Value* from = source->Find("params");
    if (from == nullptr) continue;
    for (const auto& [symbol, value] : from->members()) {
      if (!value.IsNumber()) continue;
      const auto same = std::find_if(params.begin(), params.end(), [&name = symbol](const auto& p) { return p.first == name; });
      if (same != params.end()) {
        same->second = value.AsNumber();
      } else {
        params.emplace_back(symbol, value.AsNumber());
      }
    }
  }
  std::sort(params.begin(), params.end());
  Value sorted = Value::Object();
  for (const auto& [symbol, value] : params) sorted.Set(symbol, Value::Number(value));
  out.content.Set("params", std::move(sorted));
  Value compared = Value::Array();
  for (const char* trim : {"inputTrim", "outputTrim"}) {
    const Value* value = out.content.Find(trim);
    const double gain = value != nullptr ? value->AsNumber(1.0) : 1.0;
    out.gain *= gain;
    compared.items().push_back(Value::Number(gain));
  }
  compared.items().push_back(*out.content.Find("params"));
  out.key = json::Write(compared);
  return out;
}

bool SameGain(double a, double b) { return std::abs(a - b) <= 1e-6; }

// The channels of one of several copies, and the one it is on while another plays: a bypassed
// block still applies its levels, so that one has to leave the level as it is.
struct Channels {
  std::vector<Setting> list;
  int own = 0;  // how many of them scenes use
  int idle = 0;

  explicit Channels(std::vector<Setting> settings)
      : list(std::move(settings)), own(static_cast<int>(list.size())) {
    const auto neutral = std::find_if(list.begin(), list.end(), [](const Setting& s) { return SameGain(s.gain, 1.0); });
    idle = static_cast<int>(neutral - list.begin());
    if (neutral != list.end()) return;
    Setting made = list.front();
    made.content.Set("inputTrim", Value::Number(1));
    made.content.Set("outputTrim", Value::Number(1));
    list.push_back(std::move(made));
  }

  bool Fits() const { return list.size() <= static_cast<size_t>(kChannels); }
};

class Rig {
 public:
  explicit Rig(Value& root) : blocks_(Member(root, "blocks")), edges_(Member(root, "edges")) {}

  std::vector<Value>& blocks() { return blocks_; }

  using Snapshot = std::pair<std::vector<Value>, std::vector<Value>>;
  Snapshot Save() const { return {blocks_, edges_}; }
  void Restore(const Snapshot& saved) { std::tie(blocks_, edges_) = saved; }

  // Puts an empty block in series with this one, as the last of blocks(), moving others
  // over if that makes the room. False when there is none.
  bool AddCopy(size_t index) {
    const std::string id = *Text(blocks_[index], "id");
    const auto room = MakeRoom(index);
    if (!room) return false;
    int n = 2;
    while (Find(id + "~" + std::to_string(n)) != nullptr) ++n;
    const std::string copy = id + "~" + std::to_string(n);
    for (Value& edge : edges_) {
      const char* side = room->after ? "from" : "to";
      const std::string* end = JackBlock(edge, side);
      if (end != nullptr && *end == id) SetJackBlock(edge, side, copy);
    }
    Value cable = Value::Object();
    cable.Set("id", Value::String(copy + "-cable"));
    cable.Set("from", Jack(room->after ? id : copy));
    cable.Set("to", Jack(room->after ? copy : id));
    edges_.push_back(std::move(cable));
    Value block = Value::Object();
    block.Set("id", Value::String(copy));
    block.Set("kind", *blocks_[index].Find("kind"));
    block.Set("row", Value::Number(room->row));
    block.Set("col", Value::Number(room->col));
    blocks_.push_back(std::move(block));
    return true;
  }

 private:
  struct Room {
    int row;
    int col;
    bool after;
  };

  static std::vector<Value>& Member(Value& root, std::string_view key) {
    return std::find_if(root.members().begin(), root.members().end(), [&](const auto& m) { return m.first == key; })
        ->second.items();
  }

  const Value* Find(const std::string& id) const {
    const auto it = std::find_if(blocks_.begin(), blocks_.end(), [&](const Value& b) {
      return IsBlock(b) && *Text(b, "id") == id;
    });
    return it != blocks_.end() ? &*it : nullptr;
  }

  int ColumnOf(const std::string& id) const {
    if (id == graph::kInRail || id == "-1") return -1;
    const Value* block = Find(id);
    return block != nullptr ? Int(*block, "col") : graph::kGridCols;
  }

  bool Free(int row, int col) const {
    return std::none_of(blocks_.begin(), blocks_.end(), [&](const Value& b) {
      return IsBlock(b) && Int(b, "col") == col && Int(b, "row") == row;
    });
  }

  bool EmptyColumn(int col) const {
    for (int row = 0; row < graph::kGridRows; ++row) {
      if (!Free(row, col)) return false;
    }
    return true;
  }

  void Shift(int first, int last, int by) {
    for (Value& block : blocks_) {
      if (!IsBlock(block)) continue;
      const int col = Int(block, "col");
      if (col >= first && col <= last) block.Set("col", Value::Number(col + by));
    }
  }

  std::optional<Room> MakeRoom(size_t index) {
    const std::string id = *Text(blocks_[index], "id");
    const int row = Int(blocks_[index], "row");
    const int col = Int(blocks_[index], "col");
    int start = -1;
    int end = graph::kGridCols;
    for (const Value& edge : edges_) {
      const std::string* from = JackBlock(edge, "from");
      const std::string* to = JackBlock(edge, "to");
      if (from == nullptr || to == nullptr) continue;
      if (*from == id) end = std::min(end, ColumnOf(*to));
      if (*to == id) start = std::max(start, ColumnOf(*from));
    }
    std::array<int, graph::kGridRows> rows{};
    for (int r = 0; r < graph::kGridRows; ++r) rows[static_cast<size_t>(r)] = r;
    std::stable_sort(rows.begin(), rows.end(), [&](int a, int b) { return std::abs(a - row) < std::abs(b - row); });
    for (int c = col + 1; c < end; ++c) {
      for (const int r : rows) {
        if (Free(r, c)) return Room{r, c, true};
      }
    }
    for (int c = col - 1; c > start; --c) {
      for (const int r : rows) {
        if (Free(r, c)) return Room{r, c, false};
      }
    }
    // Move the blocks between here and the nearest empty column by one.
    for (int c = col + 1; c < graph::kGridCols; ++c) {
      if (!EmptyColumn(c)) continue;
      Shift(col + 1, c - 1, 1);
      return Room{row, col + 1, true};
    }
    for (int c = col - 1; c >= 0; --c) {
      if (!EmptyColumn(c)) continue;
      Shift(c + 1, col, -1);
      return Room{row, col, true};
    }
    return std::nullopt;
  }

  std::vector<Value>& blocks_;
  std::vector<Value>& edges_;
};

}  // namespace

uint32_t ConvertToChannels(Value& root) {
  uint32_t changed = 0;
  Value assets = Value::Object();
  Rig rig(root);
  const size_t count = rig.blocks().size();
  for (size_t index = 0; index < count; ++index) {
    if (!IsBlock(rig.blocks()[index]) || !HasChannels(*Text(rig.blocks()[index], "kind"))) continue;
    const Value old = rig.blocks()[index];

    // One model or IR for all channels, and its data once, in the document's table.
    const char* const asset_key = *Text(old, "kind") == "cab" ? "ir" : "model";
    Value asset;
    if (const Value* found = old.Find(asset_key); found != nullptr && found->IsObject()) {
      asset = *found;
      if (const std::string* payload = Text(asset, "payload")) {
        const std::string* hash = Text(asset, "hash");
        const std::string name = hash != nullptr && !hash->empty() ? *hash : "block-" + *Text(old, "id");
        if (assets.Find(name) == nullptr) assets.Set(name, Value::String(*payload));
        asset.Set("hash", Value::String(name));
        Remove(asset, "payload");
      }
    }

    // The different settings its scenes need, and the one that each scene uses.
    std::array<Setting, kScenes> in;
    std::vector<Setting> settings;
    for (int s = 0; s < kScenes; ++s) in[static_cast<size_t>(s)] = SettingIn(old, s);
    const auto find = [&](auto&& matches) {
      return static_cast<int>(std::find_if(settings.begin(), settings.end(), matches) - settings.begin());
    };
    const auto place_of = [&](const Setting& wanted) {
      return find([&](const Setting& s) { return s.key == wanted.key; });
    };
    const auto count_of = [&] { return static_cast<int>(settings.size()); };
    for (const Setting& s : in) {
      if (!s.bypassed && place_of(s) == count_of()) settings.push_back(s);
    }
    if (settings.empty()) settings.push_back(in[0]);  // off in every scene: keep what it has
    std::array<int, kScenes> uses{};
    for (size_t s = 0; s < in.size(); ++s) {
      uses[s] = place_of(in[s]);
      if (uses[s] < count_of()) continue;
      // Bypassed, with knobs no other scene has: only its level is heard.
      uses[s] = find([&](const Setting& other) { return SameGain(other.gain, in[s].gain); });
      if (uses[s] == count_of()) settings.push_back(in[s]);
    }

    const auto put = [&](Value& block, const std::vector<Setting>& channels, Value scenes) {
      Value list = Value::Array();
      for (size_t c = 0; c < static_cast<size_t>(kChannels); ++c) {
        if (c >= channels.size()) {
          list.items().push_back(Value());
          continue;
        }
        Value channel = channels[c].content;
        if (asset.IsObject()) channel.Set(asset_key, asset);
        list.items().push_back(std::move(channel));
      }
      block.Set("scenes", std::move(scenes));
      block.Set("channels", std::move(list));
    };
    const auto use = [](Value& list, int channel, bool bypassed) {
      Value scene = Value::Object();
      scene.Set("channel", Value::String(std::string(1, static_cast<char>('A' + channel))));
      scene.Set("bypass", Value::Bool(bypassed));
      list.items().push_back(std::move(scene));
    };
    const auto part = [&](int from, int to) {
      return std::vector<Setting>(settings.begin() + from, settings.begin() + std::min(to, count_of()));
    };
    {
      Value& block = rig.blocks()[index];
      for (const char* key : {"params", "inputTrim", "outputTrim", "bypass", "model", "ir"}) Remove(block, key);
    }

    // Four each, or three and a channel to be on while another copy plays.
    std::vector<Channels> copies;
    if (count_of() > kChannels) {
      for (int start = 0; start < count_of();) {
        Channels four(part(start, start + kChannels));
        copies.push_back(four.Fits() ? std::move(four) : Channels(part(start, start + kChannels - 1)));
        start += copies.back().own;
      }
    }
    const Rig::Snapshot without = rig.Save();
    bool room = !copies.empty();
    for (size_t c = 1; c < copies.size() && room; ++c) room = rig.AddCopy(index);
    if (!room) rig.Restore(without);

    if (room) {
      int start = 0;
      for (size_t c = 0; c < copies.size(); ++c) {
        Value scenes = Value::Array();
        for (size_t s = 0; s < in.size(); ++s) {
          const int channel = uses[s] - start;
          const bool own = channel >= 0 && channel < copies[c].own;
          use(scenes, own ? channel : copies[c].idle, in[s].bypassed || !own);
        }
        const size_t at = c == 0 ? index : rig.blocks().size() - copies.size() + c;
        put(rig.blocks()[at], copies[c].list, std::move(scenes));
        start += copies[c].own;
      }
      continue;
    }
    Value scenes = Value::Array();
    for (size_t s = 0; s < in.size(); ++s) {
      int channel = uses[s];
      if (channel >= kChannels) {
        // Lost. A bypassed scene only needs a channel with its level.
        channel = in[s].bypassed ? find([&](const Setting& other) { return SameGain(other.gain, in[s].gain); }) : kChannels;
        if (channel >= kChannels) {
          channel = 0;
          changed |= 1u << s;
        }
      }
      use(scenes, channel, in[s].bypassed);
    }
    put(rig.blocks()[index], part(0, kChannels), std::move(scenes));
  }
  root.Set("assets", std::move(assets));
  root.Set("schemaVersion", Value::Number(3));
  return changed;
}

}  // namespace openaxe::state
