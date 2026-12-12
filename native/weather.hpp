#pragma once

#include "dsp.hpp"
#include <optional>

namespace bandshift::weather {

// AcuRite 00592TXR tower. Receive-only OOK, MSB first, ~620 us per bit.
// Wire format references (pages 3 and 9, then the Tower ID and type fields):
// https://www.osengr.org/WxShield/Downloads/Weather-Sensor-RF-Protocols.pdf
// https://gist.github.com/rct/b144c4c873aaa469545b06052c8f4136
struct Observation {
    char channel;
    unsigned id;
    int tenths;
    unsigned humidity;
};

inline std::optional<Observation> decode(uint64_t frame) {
    auto byte = [frame](int index) { return unsigned(frame >> (48-8*index)) & 255u; };
    constexpr char channels[] = {'C',0,'B','A'};
    const char channel = channels[byte(0)>>6];
    if (!channel || (byte(2)&63) != 4) return {};
    unsigned sum = 0;
    for (int index = 0; index < 6; ++index) {
        unsigned n = byte(index);
        sum += n;
        if (index < 2) continue;
        // Fold all eight bits. Even parity produces zero.
        n ^= n >> 4;
        n ^= n >> 2;
        n ^= n >> 1;
        if (n & 1) return {};
    }
    if ((sum & 255) != byte(6)) return {};
    int temp = int(128*(byte(4)&127) + (byte(5)&127)) - 1000;
    unsigned humidity = byte(3)&127;
    if (temp < -600 || temp > 800 || humidity > 100) return {};
    return Observation{channel,(byte(0)&63)*256 + byte(1),temp,humidity};
}

class Tower {
    // Work from the RF envelope, not the audio discriminator. Average energy
    // in 10 us bins. Adaptive thresholds and hysteresis keep edges stable.
    Oscillator tune;
    Lowpass channel{129,88000,sampleRate};
    unsigned samples = 0;
    float energy = 0, floor = 0, peak = 0;
    uint64_t tick = 0, rise = 0, bits = 0;
    unsigned length = 0;
    bool high = false;

    std::optional<Observation> slice(float level) {
        if (++tick <= 8) {
            // Let the channel filter fill before estimating quiet power.
            floor = peak = level;
            return {};
        }
        peak = std::max(level,peak*.992f);
        floor += (level < floor ? .12f : .001f)*(level-floor);
        float threshold = std::max({1e-6f, floor*(high ? 2.f : 3.f),
                                    floor + (peak-floor)*(high ? .22f : .4f)});
        if (high == (level > threshold)) return {};
        high = !high;
        if (high) {
            auto period = tick-rise;
            if (period<48 || period>76) length = 0;
            rise = tick;
            return {};
        }
        auto width = tick-rise;
        if (width<11 || width>53) {
            length = 0;
            return {};
        }
        bits = (bits<<1) | (width >= 31);
        if (length<56) ++length;
        if (length<56) return {};
        auto observation = decode(bits);
        if (observation) length = 0;
        return observation;
    }

public:
    explicit Tower(int offset) : tune(-offset,sampleRate) {}
    std::optional<Observation> push(IQ x) {
        channel.push(tune(x));
        if (++samples%8) return {};
        energy += channel.value().power();
        if (samples < 24) return {};
        float level = energy/3;
        samples = 0;
        energy = 0;
        return slice(level);
    }
};
} // namespace bandshift::weather
