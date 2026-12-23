#include "openaxe/dsp/convolver.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <utility>
#include <vector>

namespace openaxe::dsp {

namespace {

constexpr int kSlot = Convolver::kPartitionFrames;

// Partition sizes after the first, each a power-of-two multiple of kSlot, and
// how many partitions of its own a size must have before it is worth using:
// with fewer, its two FFTs cost more than the small partitions they replace.
constexpr std::array<int, 2> kLargePartitions = {512, 4096};
constexpr int kMinLargePartitions = 4;

// A buffer of complex numbers with the real and imaginary parts apart, so the
// compiler can vectorise the loops below.
struct Spectrum {
  std::vector<float> re;
  std::vector<float> im;

  void Assign(size_t size) {
    re.assign(size, 0.0f);
    im.assign(size, 0.0f);
  }
  void Zero() {
    std::fill(re.begin(), re.end(), 0.0f);
    std::fill(im.begin(), im.end(), 0.0f);
  }
};

// FFT of 2 * `size` real samples through a complex FFT of `size` points, split
// into steps of similar cost so a caller can spread one over time.
//
// Hand-written rather than vendored: it is short, and it keeps packages/core
// free of another third-party dependency to license and build across platforms.
//
// Spectra hold bins 0..size-1. Bins 0 and `size` are both real, so bin `size`
// lives in the imaginary part of bin 0.
class RealFft {
 public:
  explicit RealFft(int size) : size_(size) {
    const auto n = static_cast<size_t>(size);
    reversed_.resize(n);
    for (int i = 1, j = 0; i < size; ++i) {
      int bit = size >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      reversed_[static_cast<size_t>(i)] = j;
    }

    // Entries [half, 2 * half) are the twiddles of the pass that joins blocks of
    // `half` points. Computed in double: a running product would drift.
    constexpr double kPi = 3.14159265358979323846;
    twiddle_.Assign(n);
    passes_ = 1;
    for (int half = 4; half < size; half *= 2) {
      ++passes_;
      for (int k = 0; k < half; ++k) {
        const double angle = -kPi * k / half;
        twiddle_.re[static_cast<size_t>(half + k)] = static_cast<float>(std::cos(angle));
        twiddle_.im[static_cast<size_t>(half + k)] = static_cast<float>(std::sin(angle));
      }
    }
    split_.Assign(n / 2 + 1);
    for (int k = 0; k <= size / 2; ++k) {
      const double angle = -kPi * k / size;
      split_.re[static_cast<size_t>(k)] = static_cast<float>(std::cos(angle));
      split_.im[static_cast<size_t>(k)] = static_cast<float>(std::sin(angle));
    }
  }

  // Steps in one transform, in either direction: load, passes, finish.
  int Steps() const { return passes_ + 2; }

  // Real samples to spectrum. The input is `first` then `second`, `size` samples
  // each; it is only read by step 0.
  void ForwardStep(int step, const float* first, const float* second, Spectrum& out) const {
    if (step == 0) {
      const int half = size_ / 2;
      for (int i = 0; i < size_; ++i) {
        const int from = reversed_[static_cast<size_t>(i)];
        const float* pair = from < half ? first + 2 * from : second + 2 * (from - half);
        out.re[static_cast<size_t>(i)] = pair[0];
        out.im[static_cast<size_t>(i)] = pair[1];
      }
    } else if (step <= passes_) {
      Pass(step - 1, out.re.data(), out.im.data());
    } else {
      SplitForward(out.re.data(), out.im.data());
    }
  }

  // Spectrum to the last `size` of its 2 * `size` real samples - the half that
  // overlap-save keeps. Unscaled: the result is `size` times too large. `in` is
  // overwritten; `work` is scratch.
  void InverseStep(int step, Spectrum& in, Spectrum& work, float* second_half) const {
    if (step == 0) {
      SplitInverse(in.re.data(), in.im.data());
      for (int i = 0; i < size_; ++i) {
        const auto from = static_cast<size_t>(reversed_[static_cast<size_t>(i)]);
        work.re[static_cast<size_t>(i)] = in.re[from];
        work.im[static_cast<size_t>(i)] = in.im[from];
      }
    } else if (step <= passes_) {
      // A forward transform with the parts swapped is an inverse one.
      Pass(step - 1, work.im.data(), work.re.data());
    } else {
      const int half = size_ / 2;
      for (int i = 0; i < half; ++i) {
        second_half[2 * i] = work.re[static_cast<size_t>(half + i)];
        second_half[2 * i + 1] = work.im[static_cast<size_t>(half + i)];
      }
    }
  }

 private:
  // Butterfly pass `index` over bit-reversed data. Pass 0 does the first two
  // radix-2 stages, which need no multiplications; every later pass does one.
  void Pass(int index, float* re, float* im) const {
    if (index == 0) {
      for (int i = 0; i < size_; i += 4) {
        float* r = re + i;
        float* m = im + i;
        const float ar = r[0] + r[1], ai = m[0] + m[1];
        const float br = r[0] - r[1], bi = m[0] - m[1];
        const float cr = r[2] + r[3], ci = m[2] + m[3];
        const float dr = r[2] - r[3], di = m[2] - m[3];
        r[0] = ar + cr;
        m[0] = ai + ci;
        r[1] = br + di;
        m[1] = bi - dr;
        r[2] = ar - cr;
        m[2] = ai - ci;
        r[3] = br - di;
        m[3] = bi + dr;
      }
      return;
    }
    const int half = 2 << index;
    const float* wr = twiddle_.re.data() + half;
    const float* wi = twiddle_.im.data() + half;
    for (int i = 0; i < size_; i += 2 * half) {
      float* ar = re + i;
      float* ai = im + i;
      float* br = ar + half;
      float* bi = ai + half;
      for (int k = 0; k < half; ++k) {
        const float tr = br[k] * wr[k] - bi[k] * wi[k];
        const float ti = br[k] * wi[k] + bi[k] * wr[k];
        br[k] = ar[k] - tr;
        bi[k] = ai[k] - ti;
        ar[k] += tr;
        ai[k] += ti;
      }
    }
  }

  // The complex FFT packed even samples into the real part and odd ones into the
  // imaginary part; separate the two and join them into the real signal's bins.
  void SplitForward(float* re, float* im) const {
    const float dc = re[0];
    re[0] = dc + im[0];
    im[0] = dc - im[0];
    for (int k = 1; k <= size_ / 2; ++k) {
      const int m = size_ - k;
      const float er = 0.5f * (re[k] + re[m]), ei = 0.5f * (im[k] - im[m]);
      const float dr = 0.5f * (im[k] + im[m]), di = 0.5f * (re[m] - re[k]);
      const float wr = split_.re[static_cast<size_t>(k)], wi = split_.im[static_cast<size_t>(k)];
      const float tr = dr * wr - di * wi, ti = dr * wi + di * wr;
      re[k] = er + tr;
      im[k] = ei + ti;
      re[m] = er - tr;
      im[m] = ti - ei;
    }
  }

  // Undo SplitForward.
  void SplitInverse(float* re, float* im) const {
    const float dc = re[0];
    re[0] = 0.5f * (dc + im[0]);
    im[0] = 0.5f * (dc - im[0]);
    for (int k = 1; k <= size_ / 2; ++k) {
      const int m = size_ - k;
      const float er = 0.5f * (re[k] + re[m]), ei = 0.5f * (im[k] - im[m]);
      const float dr = 0.5f * (re[k] - re[m]), di = 0.5f * (im[k] + im[m]);
      const float wr = split_.re[static_cast<size_t>(k)], wi = -split_.im[static_cast<size_t>(k)];
      const float tr = dr * wr - di * wi, ti = dr * wi + di * wr;
      re[k] = er - ti;
      im[k] = ei + tr;
      re[m] = er + ti;
      im[m] = tr - ei;
    }
  }

  int size_;
  int passes_ = 0;
  std::vector<int> reversed_;
  Spectrum twiddle_;
  Spectrum split_;
};

// A run of equal-sized IR partitions and the frequency-domain delay line that
// convolves them: overlap-save, one input block of `size` samples at a time.
//
// The work for one input block is a list of steps - forward FFT, one
// multiply-accumulate per partition, inverse FFT - so it can be done at once
// (the smallest partitions) or a share at a time (the large ones).
class Stage {
 public:
  // `count` is how many taps of the IR this stage covers. Every partition of them
  // needs a call of LoadPartition before the first Step.
  Stage(int size, int count) : size_(size), partitions_((count + size - 1) / size), fft_(size) {
    const auto n = static_cast<size_t>(size);
    ir_.resize(static_cast<size_t>(partitions_));
    history_.resize(static_cast<size_t>(partitions_));
    sum_.Assign(n);
    work_.Assign(n);
  }

  // `taps` is the part of the IR this stage covers, `count` of them.
  void LoadPartition(int k, const float* taps, int count) {
    const auto n = static_cast<size_t>(size_);
    // The inverse FFT's scale, folded into the IR.
    const float scale = 1.0f / static_cast<float>(size_);
    std::vector<float> block(n, 0.0f);
    const std::vector<float> zeros(n, 0.0f);
    const int offset = k * size_;
    const int used = std::min(size_, count - offset);
    for (int i = 0; i < used; ++i) block[static_cast<size_t>(i)] = taps[offset + i] * scale;
    Spectrum& spectrum = ir_[static_cast<size_t>(k)];
    spectrum.Assign(n);
    // Zeros in the second half keep the products linear convolutions, not
    // circular ones.
    for (int step = 0; step < fft_.Steps(); ++step) {
      fft_.ForwardStep(step, block.data(), zeros.data(), spectrum);
    }
    history_[static_cast<size_t>(k)].Assign(n);
  }

  int size() const { return size_; }
  int Steps() const { return 2 * fft_.Steps() + partitions_; }

  // Run one step for the input block `current`, which followed `previous`. Only
  // step 0 reads the input; the last step writes `size` samples to `out`.
  void Step(int step, const float* previous, const float* current, float* out) {
    const int fft_steps = fft_.Steps();
    if (step < fft_steps) {
      if (step == 0) {
        newest_ = (newest_ + 1) % partitions_;
        filled_ = std::min(filled_ + 1, partitions_);
      }
      fft_.ForwardStep(step, previous, current, history_[static_cast<size_t>(newest_)]);
      return;
    }
    step -= fft_steps;
    if (step < partitions_) {
      if (step == 0) sum_.Zero();
      if (step >= filled_) return;  // no input that long ago
      // IR partition k pairs with the input block from k blocks back.
      const int slot = newest_ >= step ? newest_ - step : newest_ - step + partitions_;
      Accumulate(history_[static_cast<size_t>(slot)], ir_[static_cast<size_t>(step)]);
      return;
    }
    fft_.InverseStep(step - partitions_, sum_, work_, out);
  }

  // Forgets the history without touching it: a long IR has megabytes of it.
  void Reset() {
    newest_ = 0;
    filled_ = 0;
  }

 private:
  void Accumulate(const Spectrum& x, const Spectrum& h) {
    const float* xr = x.re.data();
    const float* xi = x.im.data();
    const float* hr = h.re.data();
    const float* hi = h.im.data();
    float* sr = sum_.re.data();
    float* si = sum_.im.data();
    // Bin 0 holds two real bins - see RealFft.
    sr[0] += xr[0] * hr[0];
    si[0] += xi[0] * hi[0];
    for (int i = 1; i < size_; ++i) {
      sr[i] += xr[i] * hr[i] - xi[i] * hi[i];
      si[i] += xr[i] * hi[i] + xi[i] * hr[i];
    }
  }

  int size_;
  int partitions_;
  RealFft fft_;
  std::vector<Spectrum> ir_;
  std::vector<Spectrum> history_;  // ring of input spectra, one per partition
  int newest_ = 0;                 // slot of the latest one
  int filled_ = 0;                 // how many hold input from since the last Reset
  Spectrum sum_;
  Spectrum work_;
};

// A Stage with large partitions, fed and read one slot (kSlot samples) at a time.
//
// Its taps start at 2 * size, so the result for an input block is first needed
// `size` samples after that block is complete. The work is spread evenly over
// that time, which is what keeps a large FFT from landing in one audio buffer.
class SpreadStage {
 public:
  SpreadStage(int size, int count) : stage_(size, count), slots_(size / kSlot) {
    for (auto* buffer : {&input_[0], &input_[1], &ready_, &pending_}) {
      buffer->assign(static_cast<size_t>(size), 0.0f);
    }
  }

  void LoadPartition(int k, const float* taps, int count) { stage_.LoadPartition(k, taps, count); }

  // Take the slot of input just completed, do one share of the work, and add this
  // stage's part of the next slot of output to `out`.
  void Advance(const float* in, float* out) {
    std::copy_n(in, kSlot, input_[filling_].data() + slot_ * kSlot);
    if (++slot_ == slots_) {
      slot_ = 0;
      filling_ ^= 1;
      std::swap(ready_, pending_);
      step_ = 0;
      running_ = true;
    }
    if (running_) {
      // Rounded up, so step 0 has read the input before the next slot
      // overwrites it, and the last share ends the job.
      const int steps = stage_.Steps();
      const auto due = static_cast<int>(
          (static_cast<long long>(steps) * (slot_ + 1) + slots_ - 1) / slots_);
      for (; step_ < due; ++step_) {
        stage_.Step(step_, input_[filling_].data(), input_[filling_ ^ 1].data(), pending_.data());
      }
    }
    const float* from = ready_.data() + slot_ * kSlot;
    for (int i = 0; i < kSlot; ++i) out[i] += from[i];
  }

  void Reset() {
    stage_.Reset();
    for (auto* buffer : {&input_[0], &input_[1], &ready_, &pending_}) {
      std::fill(buffer->begin(), buffer->end(), 0.0f);
    }
    filling_ = 0;
    slot_ = 0;
    step_ = 0;
    running_ = false;
  }

 private:
  Stage stage_;
  int slots_;                                // slots per partition
  std::array<std::vector<float>, 2> input_;  // the block being filled, and the one before
  size_t filling_ = 0;
  int slot_ = 0;                // slots of the current block already filled
  int step_ = 0;                // next step of the running job
  bool running_ = false;        // false until the first block is complete
  std::vector<float> ready_;    // output being played
  std::vector<float> pending_;  // output being computed, for the next block
};

}  // namespace

// The IR is cut into three kinds of part, by distance from its start:
//
//   * The first kPartitionFrames taps run as a plain time-domain FIR. This is
//     what makes the convolver zero-latency for any block size: the newest output
//     sample depends on the newest input sample, and a block-based FFT can never
//     provide that.
//   * Then partitions of kPartitionFrames. Their output only involves input from
//     at least kPartitionFrames samples ago, so each slot of it is computed in
//     one go at the slot boundary before it.
//   * Then, for longer IRs, partitions of 512 and 4096, each starting at twice
//     its own size so its work can be spread (see SpreadStage).
struct Convolver::Impl {
  std::vector<float> head_taps;
  std::vector<Stage> small;         // at most one: the kPartitionFrames partitions
  std::vector<SpreadStage> spread;  // the larger ones, by size

  // [previous slot | current slot] of input: the head FIR's history and the
  // smallest partitions' overlap-save frame.
  std::array<float, 2 * kSlot> input{};
  int pos = 0;  // samples filled into the current slot, 0..kSlot-1

  // Everything but the head's contribution to the current slot of output.
  std::array<float, kSlot> tail{};
  int ir_length = 0;

  // An IR on its way in: the partitions still to transform.
  struct Part {
    int stage;  // of `spread`, or -1 for `small`
    int size, start, count;
  };
  std::vector<float> loading;
  std::vector<Part> parts;
  size_t part = 0;
  int partition = 0;

  void CrossSlotBoundary() {
    const float* previous = input.data();
    const float* current = input.data() + kSlot;
    if (!small.empty()) {
      Stage& stage = small.front();
      for (int step = 0; step < stage.Steps(); ++step) {
        stage.Step(step, previous, current, tail.data());
      }
    }
    for (SpreadStage& stage : spread) stage.Advance(current, tail.data());
    std::copy_n(input.begin() + kSlot, kSlot, input.begin());
    pos = 0;
  }

  // Convolve `count` samples in place, all within the current slot.
  void ProcessWithinSlot(float* samples, int count) {
    float* now = input.data() + kSlot + pos;
    std::copy_n(samples, count, now);
    std::copy_n(tail.data() + pos, count, samples);
    const int taps = static_cast<int>(head_taps.size());
    for (int j = 0; j < taps; ++j) {
      const float tap = head_taps[static_cast<size_t>(j)];
      const float* from = now - j;
      for (int i = 0; i < count; ++i) samples[i] += tap * from[i];
    }
    pos += count;
    if (pos == kSlot) CrossSlotBoundary();
  }
};

Convolver::Convolver() : impl_(std::make_unique<Impl>()) {}

Convolver::~Convolver() = default;

// Split the IR as described above Impl, transforming every partition once here so
// Process() only ever multiplies spectra.
void Convolver::SetImpulseResponse(const float* samples, int length) {
  BeginImpulseResponse(samples, length);
  while (!LoadStep()) {
  }
}

void Convolver::BeginImpulseResponse(const float* samples, int length) {
  Clear();
  if (!samples || length <= 0) return;

  int start = std::min(length, kPartitionFrames);
  impl_->head_taps.assign(samples, samples + start);

  // Each size runs from `start` until the next size in use takes over, at twice
  // that size.
  int size = kPartitionFrames;
  const auto add_until = [&](int end) {
    if (end <= start) return;
    if (size == kPartitionFrames) {
      impl_->small.emplace_back(size, end - start);
      impl_->parts.push_back({-1, size, start, end - start});
    } else {
      impl_->spread.emplace_back(size, end - start);
      impl_->parts.push_back({static_cast<int>(impl_->spread.size()) - 1, size, start, end - start});
    }
    start = end;
  };
  for (const int larger : kLargePartitions) {
    if (length / larger < 2 + kMinLargePartitions) break;
    add_until(2 * larger);
    size = larger;
  }
  add_until(length);
  impl_->loading.assign(samples, samples + length);
}

// Transform some more of it, `kTapsPerStep` or so. True once all is in.
bool Convolver::LoadStep() {
  constexpr int kTapsPerStep = 1 << 16;
  Impl& impl = *impl_;
  int taps = 0;
  while (impl.part < impl.parts.size()) {
    if (taps >= kTapsPerStep) return false;
    const Impl::Part& part = impl.parts[impl.part];
    const float* const from = impl.loading.data() + part.start;
    if (part.stage < 0) {
      impl.small.front().LoadPartition(impl.partition, from, part.count);
    } else {
      impl.spread[static_cast<size_t>(part.stage)].LoadPartition(impl.partition, from, part.count);
    }
    taps += part.size;
    if (++impl.partition * part.size >= part.count) {
      impl.partition = 0;
      ++impl.part;
    }
  }
  if (!impl.loading.empty()) {
    impl.ir_length = static_cast<int>(impl.loading.size());
    std::vector<float>().swap(impl.loading);
  }
  return true;
}

bool Convolver::HasImpulseResponse() const { return impl_->ir_length > 0; }

int Convolver::ImpulseResponseLength() const { return impl_->ir_length; }

// Forget the IR entirely; Process becomes a passthrough again.
void Convolver::Clear() {
  impl_->head_taps.clear();
  impl_->small.clear();
  impl_->spread.clear();
  impl_->ir_length = 0;
  std::vector<float>().swap(impl_->loading);
  impl_->parts.clear();
  impl_->part = 0;
  impl_->partition = 0;
  ResetState();
}

// Drop the tail and all buffered input, keeping the IR.
void Convolver::ResetState() {
  for (Stage& stage : impl_->small) stage.Reset();
  for (SpreadStage& stage : impl_->spread) stage.Reset();
  impl_->input.fill(0.0f);
  impl_->pos = 0;
  impl_->tail.fill(0.0f);
}

// Convolve in place, up to one slot boundary at a time. Passthrough while no IR
// is installed.
void Convolver::Process(float* samples, int num_frames) {
  if (!samples || num_frames <= 0 || impl_->ir_length == 0) return;
  while (num_frames > 0) {
    const int count = std::min(num_frames, kPartitionFrames - impl_->pos);
    impl_->ProcessWithinSlot(samples, count);
    samples += count;
    num_frames -= count;
  }
}

// Always zero: the direct head means the newest output sample never waits on a
// block boundary, whatever size the caller's blocks are.
int Convolver::LatencyFrames() const { return 0; }

}  // namespace openaxe::dsp
