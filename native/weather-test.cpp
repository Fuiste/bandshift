#include "weather.hpp"
#include <cstdio>

using namespace bandshift;
using namespace bandshift::weather;

static void require(bool ok) { if (!ok) throw std::runtime_error("invalid tower observation"); }

// Independently constructed 00592TXR vectors following Weather Sensor RF
// Protocols p. 9. A-8483 gives 55% RH, 9*128+61=1213 -> 21.3 C. The six
// bytes sum to 709 (0xc5 modulo 256). B-1982 gives 91% and -5.7 C.
constexpr uint64_t warm = 0xE12344B709BDC5;
constexpr uint64_t cold = 0x87BE44DB87AF9A;

int main() {
    auto a = decode(warm), b = decode(cold);
    require(a && a->channel=='A' && a->id==8483 && a->humidity==55 && a->tenths==213);
    require(b && b->channel=='B' && b->id==1982 && b->humidity==91 && b->tenths==-57);
    for (int bit=0; bit<56; ++bit) require(!decode(warm ^ (1ULL<<bit)));
    require(!decode(0xE123443709BD45));  // checksum matches, parity fails
    require(!decode(0x612344B709BD45));  // reserved channel

    // Simulated noisy OOK at +153 kHz with a -30 kHz tuning error and jitter.
    Tower rx(183000);
    uint32_t random = 1;
    auto noise = [&]() {
        random = 1664525*random + 1013904223;
        return float(random >> 24)*.0003f - .038f;
    };
    unsigned n = 0;
    std::vector<Observation> got;
    auto samples = [&](int us, float level) {
        for (int i=0; i<us*12/5; ++i) {
            auto x = phasor(2*pi*153000*n++/sampleRate)*level + IQ{noise(),noise()};
            if (auto reading = rx.push(x)) got.push_back(*reading);
        }
    };
    samples(4300,0);
    for (auto frame : {warm, cold^1, cold}) {
        for (int j=0; j<4; ++j) { samples(600,.25f); samples(600,0); }
        for (int bit=55; bit>=0; --bit) {
            int width = ((frame>>bit)&1 ? 405 : 215) + bit%41 - 20;
            samples(width,.25f);
            samples(620-width,0);
        }
        samples(220,.25f);
        samples(3000,0);
    }
    require(got.size()==2 && got[0].id==8483 && got[1].id==1982);
    std::puts("ok: tower OOK, timing variation, parity, checksum, negative temperature");
}
