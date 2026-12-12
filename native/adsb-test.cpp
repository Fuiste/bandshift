#include "adsb.hpp"
#include <cstdlib>
#include <iostream>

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
} // namespace

int main() {
    messages();
    std::cout << "ADS-B decoder tests passed\n";
}
