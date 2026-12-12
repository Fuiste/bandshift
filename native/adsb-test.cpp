#include "adsb.hpp"
#include <cstdlib>
#include <iostream>
#include <vector>

namespace {
using namespace bandshift::adsb;

void check(bool ok, const char* what) {
    if (!ok) {
        std::cerr << "failed: " << what << '\n';
        std::exit(1);
    }
}

Frame parse(const std::string& hex) {
    Frame frame{};
    for (std::size_t i = 0; i < frame.size(); ++i)
        frame[i] = std::uint8_t(std::stoi(hex.substr(i * 2, 2), nullptr, 16));
    return frame;
}

// Independent example messages and expected values from Junzi Sun.
// https://mode-s.org/1090mhz/content/ads-b/2-identification.html
// https://mode-s.org/1090mhz/content/ads-b/3-airborne-position.html
// https://mode-s.org/1090mhz/content/ads-b/5-airborne-velocity.html
const Frame identification = parse("8D4840D6202CC371C32CE0576098");
const Frame even = parse("8D40621D58C382D690C8AC2863A7");
const Frame odd = parse("8D40621D58C386435CC412692AD6");
const Frame velocity = parse("8D485020994409940838175B284F");
const Frame airspeed = parse("8DA05F219B06B6AF189400CBC33F");

void messages() {
    for (auto frame : {identification, even, odd, velocity, airspeed}) {
        check(valid(frame), "good CRC");
        for (int bit = 0; bit < 112; ++bit) {
            auto damaged = frame;
            damaged[bit / 8] ^= 1 << (bit % 8);
            check(!valid(damaged), "reject a flipped bit");
        }
    }
    check(!valid({}), "reject non-DF17 frames even when the CRC is zero");
    check(json(fields(identification)) == R"({"hex":"4840D6","callsign":"KLM1023"})", "callsign");
    check(json(fields(velocity)) == R"({"hex":"485020","speed":159,"track":182.88,"roc":-832})",
          "ground vector and vertical speed");
    check(!fields(airspeed).speed && !fields(airspeed).track, "omit airspeed and heading");
    check(!pressureFeet(0) && pressureFeet(0x080) == -1200 && pressureFeet(0x082) == -300,
          "missing and reflected Gillham codes");

    Positions positions;
    check(json(positions.observe(odd, 0)) == R"({"hex":"40621D","alt":38000})", "single CPR");
    check(json(positions.observe(even, rate)) ==
          R"({"hex":"40621D","alt":38000,"lat":52.257202,"lon":3.919373})", "even fix");
    const auto next = positions.observe(odd, 2 * rate).position;
    check(next && std::abs(next->lat - 52.26578) < 1e-5 &&
          std::abs(next->lon - 3.93891) < 1e-5, "odd fix");
    check(!positions.observe(even, 12 * rate + 1).position, "expired CPR");
    check(!airborne({0.2, 0, 0}, {0.8, 0, 1}), "impossible latitude");
    check(longitudeZones(0) == 59 && longitudeZones(-87) == 2 &&
          longitudeZones(89) == 1, "CPR zone limits");
}

using Bytes = std::vector<std::uint8_t>;

// Independent forward model. Construct the 240 pulses on a 2 MHz clock,
// then sample with a fractional delay, carrier offset and deterministic noise.
Bytes signal(const Frame& frame, double offset = 0, bool integrate = true) {
    std::string chips = "1010000101000000";
    for (const auto byte : frame)
        for (int mask = 128; mask; mask >>= 1) chips += (byte & mask) ? "10" : "01";
    unsigned seed = 94;
    auto adc = [&](double v) {
        seed = 1664525u * seed + 1013904223u;
        return std::uint8_t(128 + std::lround(v) + int((seed >> 20) % 9) - 4);
    };
    Bytes samples;
    const int resolution = integrate ? 40 : 1;
    for (int n = 0; n < 288; ++n) {
        double amplitude = 0;
        for (int k = 0; k < resolution; ++k) {
            const auto chip = std::floor((n + (k + 0.5) / resolution - offset) * 2 / 2.4);
            if (chip >= 0 && chip < 240 && chips[int(chip)] == '1') amplitude += 96.0 / resolution;
        }
        samples.push_back(adc(amplitude * std::cos(0.071*n)));
        samples.push_back(adc(amplitude * std::sin(0.071*n)));
    }
    return samples;
}

std::vector<std::string> receive(const Bytes& iq, std::size_t chunk) {
    std::vector<std::string> reports;
    bandshift::AdsbDecoder decoder;
    for (std::size_t i = 0; i < iq.size(); i += chunk)
        decoder.push(iq.data() + i, (std::min)(chunk, iq.size() - i),
                     [&](const std::string& r) { reports.push_back(r); });
    return reports;
}

void samples() {
    for (bool integrated : {false, true}) {
        for (int i = -10; i <= 10; ++i) {
            const auto iq = signal(identification, i * 0.05, integrated);
            const auto r = receive(iq, 7);
            check(r.size() == 1 && r[0] == json(fields(identification)), "fractional preamble timing");
        }
    }
    Bytes iq(1022, 127);
    for (const auto frame : {identification, odd, even, velocity}) {
        const auto fragment = signal(frame);
        iq.insert(iq.end(), fragment.begin(), fragment.end());
    }
    for (std::size_t size : {1, 2, 17, 576, 4096}) {
        const auto r = receive(iq, size);
        check(r.size() == 4 && r[0] == json(fields(identification)) &&
              r[1].find("lat") == std::string::npos && r[2].find("52.257202") != std::string::npos &&
              r[3] == json(fields(velocity)), "chunk boundaries and CPR continuity");
    }
    auto corrupted = identification;
    corrupted[13] ^= 1;
    check(receive(signal(corrupted), 16).empty(), "ignore corrupt IQ");
    auto missing = signal(identification);
    std::fill_n(missing.begin(), 38, 127);
    check(receive(missing, 37).empty(), "missing preamble");
    Bytes noise(1 << 19);
    unsigned seed = 991;
    for (auto& byte : noise) {
        seed = 1664525u * seed + 1013904223u;
        byte = seed >> 24;
    }
    check(receive(noise, 16384).empty(), "noise-only capture");
}
} // namespace

int main() {
    messages();
    samples();
    std::cout << "ADS-B decoder tests passed\n";
}
