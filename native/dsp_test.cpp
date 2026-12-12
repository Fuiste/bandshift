#include "dsp.hpp"
#include <cstdio>

using namespace bandshift;

static void require(bool ok, const char* msg) {
    if (!ok) throw std::runtime_error(msg);
}

// Generate an independent complex station +123 kHz from center and check
// coherent audio power against the actual output (not the input waveform).
static void checkTone(Mode mode, double squelch = -80, bool wrongSide = false) {
    constexpr int tone = 1000, offset = 123000;
    Demodulator demod(mode, bandwidth(mode, 0), offset, squelch);
    int count = 0;
    double power = 0, real = 0, imag = 0;
    for (int n = 0; n < int(sampleRate/5); ++n) {
        double t = 2*pi*n/sampleRate;
        double phase = offset*t, amp = .35;
        if (mode == Mode::AM) amp *= 1 + .5*std::sin(tone*t);
        if (mode == Mode::WFM) phase += 45*std::sin(tone*t);
        if (mode == Mode::NFM) phase += 1.7*std::sin(tone*t);
        if (mode == Mode::USB || mode == Mode::LSB)
            phase += ((mode == Mode::USB) != wrongSide ? 1 : -1) * tone*t;
        int16_t out;
        if (!demod.push({float(amp*std::cos(phase)),float(amp*std::sin(phase))}, out)) continue;
        if (++count <= int(audioRate/10)) continue;
        double angle = 2*pi*(mode == Mode::CW ? 700 : tone)*count/audioRate;
        power += double(out)*out;
        real += out*std::cos(angle);
        imag += out*std::sin(angle);
    }
    require(count == int(audioRate/5), "incorrect audio rate");
    if (squelch == 0 || wrongSide) {
        require(power == 0, "rejected signal opened gate");
    } else {
        require(power > 1e9, "no audio");
        double fraction = 2*(real*real + imag*imag)/(power*(audioRate/10));
        require(fraction > .98, "distorted or incorrect audio tone");
    }
}

int main() {
    Spectrum fft;
    Spectrum::Bins bins;
    for (unsigned n = 0; n < Spectrum::period; ++n)
        require(fft.push(phasor(-2*pi*175*n/Spectrum::size)*.5f) == (n+1==Spectrum::period),
                "spectrum cadence");
    require(std::abs(fft.read(bins) + 6.0206) < .01, "incorrect dbfs");
    require(std::max_element(bins.begin(),bins.end()) - bins.begin() == 1024-175, "unshifted fft");
    Spectrum hunt;
    for (unsigned n = 0; n < Spectrum::period; ++n)
        hunt.push(n>=6300 && n<10396 ? phasor(2*pi*91*n/Spectrum::size)*.5f : IQ{});
    require(std::abs(hunt.read(bins) + 6.0206) < .01 && bins[1024+91] >= 242,
            "missed isolated burst between snapshots");
    for (Mode m : {Mode::WFM, Mode::NFM, Mode::AM, Mode::USB, Mode::LSB, Mode::CW})
        checkTone(m);
    checkTone(Mode::WFM, 0);
    checkTone(Mode::USB, -60, true);
    checkTone(Mode::LSB, -60, true);
    std::puts("ok: fft frequency, amplitude, cadence, six demodulators, squelch, sideband rejection");
}
