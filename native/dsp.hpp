#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

namespace bandshift {
constexpr unsigned sampleRate = 2400000;
constexpr unsigned audioRate = 48000;
constexpr double pi = 3.14159265358979323846;

struct IQ {
    float i = 0, q = 0;
    float power() const { return i*i + q*q; }
    IQ operator*(IQ b) const { return {i*b.i - q*b.q, i*b.q + q*b.i}; }
    IQ operator*(float k) const { return {i*k, q*k}; }
    IQ operator+(IQ b) const { return {i+b.i, q+b.q}; }
    IQ operator-(IQ b) const { return {i-b.i, q-b.q}; }
};

inline IQ phasor(double rad) { return {float(std::cos(rad)), float(std::sin(rad))}; }

class Oscillator {
    IQ phase{1,0}, step;
    unsigned age = 0;
public:
    Oscillator(double hz, unsigned rate) : step(phasor(2*pi*hz/rate)) {}
    IQ operator()(IQ x) {
        IQ mixed = x * phase;
        phase = phase * step;
        if (++age == 4096) {
            phase = phase * (1.f / std::sqrt(phase.power()));
            age = 0;
        }
        return mixed;
    }
};

// Real, symmetric Blackman-windowed sinc. Mirror the delay line so dot products
// are contiguous. In a decimator we only evaluate the surviving outputs.
class Lowpass {
    std::vector<float> taps;
    std::vector<IQ> delay;
    size_t head = 0;
public:
    Lowpass(int length, double cutoff, unsigned rate) : taps(length), delay(2*length) {
        double k = 2*pi*cutoff/rate, sum = 0;
        for (int n = 0; n < length; ++n) {
            double a = 2*pi*n/(length-1);
            double w = .42 - .5*std::cos(a) + .08*std::cos(2*a);
            int t = n - length/2;
            taps[n] = float(w * (t ? std::sin(k*t)/t : k));
            sum += taps[n];
        }
        for (float &tap : taps) tap /= float(sum);
    }

    void push(IQ x) {
        if (head == 0) head = taps.size();
        --head;
        delay[head] = delay[head+taps.size()] = x;
    }

    IQ value() const {
        const IQ* x = delay.data() + head;
        const size_t mid = taps.size()/2;
        IQ y = x[mid] * taps[mid];
        for (size_t i = 0; i < mid; ++i)
            y = y + (x[i] + x[2*mid-i]) * taps[i];
        return y;
    }
};

// Shifted, Hann-windowed spectrum. Half-overlap covers brief transmissions
// even near a window edge. Bin 1024 is center. Full scale = unit phasor.
class Spectrum {
public:
    static constexpr unsigned size = 2048, period = sampleRate/20;
    using Bins = std::array<uint8_t, size>;
private:
    std::array<IQ, size> history{}, buffer{};
    std::array<IQ, size/2> roots{};
    std::array<float, size> window{}, powers{};
    unsigned position = 0, write = 0;
    bool primed = false;

    void transform() {
        for (unsigned i = 1, j = 0; i < size; ++i) {
            unsigned bit = size/2;
            while (j & bit) { j ^= bit; bit >>= 1; }
            j ^= bit;
            if (i < j) std::swap(buffer[i], buffer[j]);
        }
        for (unsigned step = 1; step < size; step *= 2)
            for (unsigned k = 0; k < size; k += step * 2)
                for (unsigned j = 0; j < step; ++j) {
                    IQ a = buffer[k+j], b = buffer[k+j+step] * roots[j*(size/2/step)];
                    buffer[k+j] = a+b;
                    buffer[k+j+step] = a-b;
                }
        for (unsigned j = 0; j < size; ++j)
            powers[j] = std::max(powers[j], buffer[j^(size/2)].power());
    }

public:
    Spectrum() {
        for (unsigned i = 0; i < size; ++i)
            window[i] = float((1-std::cos(2*pi*i/size))/size);
        for (unsigned i = 0; i < size/2; ++i)
            roots[i] = phasor(-2*pi*i/size);
    }

    bool push(IQ x) {
        history[write++] = x;
        if (write == size) {
            write = 0;
            primed = true;
        }
        ++position;
        if (primed && (write % (size/2) == 0 || position == period)) {
            for (unsigned i = 0; i < size; ++i)
                buffer[i] = history[(write+i)%size] * window[i];
            transform();
        }
        if (position < period) return false;
        position = 0;
        return true;
    }

    float read(Bins& bins) {
        float peak = -128;
        for (unsigned i = 0; i < size; ++i) {
            float db = std::clamp(10.f*std::log10(std::max(1e-13f, powers[i])), -128.f, 0.f);
            bins[i] = uint8_t(std::lround((db + 128.f)*(255.f/128.f)));
            peak = std::max(peak, db);
        }
        powers.fill(0);
        return peak;
    }
};

enum class Mode { WFM, NFM, AM, USB, LSB, CW, IQ, ADSB };

inline Mode parseMode(const std::string& name) {
    constexpr const char* names[] = {"WFM","NFM","AM","USB","LSB","CW","IQ","ADSB"};
    for (int i = 0; i < 8; ++i) if (names[i] == name) return Mode(i);
    throw std::runtime_error("unknown demodulator");
}

inline int bandwidth(Mode mode, int requested) {
    // Full channel widths in Hz. SSB is a single sideband, starting at 200 Hz.
    constexpr int defaults[] = {150000,12500,10000,2700,2700,500};
    constexpr int minimum[] = {50000,4000,2000,500,500,100};
    constexpr int maximum[] = {200000,32000,32000,12000,12000,4000};
    if (mode == Mode::IQ || mode == Mode::ADSB) return 0;
    int i = int(mode);
    if (!requested) return defaults[i];
    if (requested < minimum[i] || requested > maximum[i])
        throw std::runtime_error("unsupported bandwidth for mode");
    return requested;
}

class Demodulator {
    static constexpr unsigned intermediate = sampleRate/10;
    Mode mode;
    float threshold, deviation;
    Oscillator tune, restore;
    Lowpass rf, decimate, channel, audio;
    unsigned phase = 0;
    IQ previous{};
    float dc = 0, envelope = 0, power = 0, deemphasis = 0, gate = 0;

    static double sideCenter(Mode mode, int width) {
        if (mode == Mode::USB) return 200 + .5*width;
        if (mode == Mode::LSB) return -(200 + .5*width);
        return 0;
    }

    float discriminator(IQ x, unsigned rate) {
        IQ delta = x * IQ{previous.i, -previous.q};
        previous = x;
        return std::atan2(delta.q, delta.i) * (rate / (float(2*pi)*deviation));
    }

public:
    Demodulator(Mode m, int width, int offset, double squelch)
        : mode(m), threshold(float(std::pow(10., squelch / 10.))),
          deviation(m == Mode::WFM ? 75000.f : (width < 16000 ? 2500.f : 5000.f)),
          tune(-offset-sideCenter(m,width), sampleRate),
          restore(m == Mode::CW ? 700 : sideCenter(m,width), audioRate),
          rf(m == Mode::WFM ? 193 : 89, m == Mode::WFM ? width*.5 : 65000, sampleRate),
          decimate(113, m == Mode::WFM ? 15000 : 19000, intermediate),
          channel(m == Mode::CW ? 769 : 321, width*.5, audioRate),
          audio(81, std::min(3600., .33*width), audioRate) {}

    bool push(IQ x, int16_t& out) {
        rf.push(tune(x));
        if (++phase % 10) return false;
        IQ y = rf.value();
        const bool wide = mode == Mode::WFM;
        if (wide) {
            power += .0005f * (y.power()-power);
            // 75 microsecond US wide-FM de-emphasis at 240 kHz.
            deemphasis += .05404053f * (discriminator(y,intermediate) - deemphasis);
            y = {deemphasis,0};
        }
        decimate.push(y);
        if (phase < 50) return false;
        phase = 0;
        y = decimate.value();
        if (!wide) {
            channel.push(y);
            y = channel.value();
            power += .0025f * (y.power()-power);
        }

        float sample = y.i;
        if (mode == Mode::NFM) {
            audio.push({discriminator(y,audioRate),0});
            sample = audio.value().i;
        } else if (mode == Mode::AM) {
            sample = std::sqrt(y.power());
        } else if (!wide) {
            sample = restore(y).i;
        }

        // Remove audio DC after demodulation, preserving an AM carrier at zero IF.
        dc += .0065f * (sample-dc);
        sample -= dc;
        if (!wide && mode != Mode::NFM) {
            float a = std::abs(sample);
            envelope += (a > envelope ? .004f : .00004f) * (a-envelope);
            sample *= .36f / std::max(envelope,.001f);
        }
        gate += .008f * (float(power >= threshold) - gate);
        out = int16_t(std::clamp(sample * gate, -1.f, 1.f) * 30000.f);
        return true;
    }
};
} // namespace bandshift
