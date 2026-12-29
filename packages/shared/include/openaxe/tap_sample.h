#pragma once

#include <atomic>

namespace openaxe {

// One sample of a monitor-tap ring. The audio thread overwrites the ring while
// the UI thread may be copying it, and the seqlock around it only throws a
// mixed copy away afterwards, so the accesses themselves must be atomic.
// Relaxed is enough (a plain load/store on every target): the seqlock's fences
// do the ordering. Copyable, unlike std::atomic, so a std::vector can hold it;
// std::atomic_ref would do the same but Apple's and the NDK's libc++ lack it.
class TapSample {
 public:
  TapSample(float v = 0.0f) noexcept : v_(v) {}
  TapSample(const TapSample& other) noexcept : v_(static_cast<float>(other)) {}
  TapSample& operator=(const TapSample& other) noexcept {
    return *this = static_cast<float>(other);
  }
  TapSample& operator=(float v) noexcept {
    v_.store(v, std::memory_order_relaxed);
    return *this;
  }
  operator float() const noexcept { return v_.load(std::memory_order_relaxed); }

 private:
  std::atomic<float> v_;
  static_assert(std::atomic<float>::is_always_lock_free);
};

}  // namespace openaxe
