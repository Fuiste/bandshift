#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iomanip>
#include <initializer_list>
#include <locale>
#include <optional>
#include <sstream>
#include <string>
#include <unordered_map>

// DF17 extended squitters. Bit positions below use the one-based numbering in
// Sun, The 1090 Megahertz Riddle, chapters 4, 5, 7, 10 and 13.
// https://mode-s.org/1090mhz/
namespace bandshift::adsb {

using Frame = std::array<std::uint8_t, 14>;
constexpr double pi = 3.14159265358979323846;
constexpr std::uint64_t rate = 2400000;

inline int bits(const Frame& frame, int first, int width) {
    int value = 0;
    for (int i = first - 1; i < first - 1 + width; ++i)
        value = (value << 1) | ((frame[i / 8] >> (7 - i % 8)) & 1);
    return value;
}

inline bool valid(const Frame& frame) {
    if (bits(frame, 1, 5) != 17) return false;
    unsigned crc = 0;
    for (const auto byte : frame) {
        crc ^= unsigned(byte) << 16;
        for (int i = 0; i < 8; ++i)
            crc = (crc << 1) ^ ((crc & 0x800000) ? 0x1fff409 : 0);
    }
    return crc == 0;
}

inline std::string callsign(const Frame& frame) {
    std::string id;
    for (int bit = 41; bit <= 83; bit += 6) {
        const int n = bits(frame, bit, 6);
        if (n >= 1 && n <= 26) id += char('A' + n - 1);
        else if (n >= 48 && n <= 57) id += char(n);
        else if (n == 32) id += ' ';
        else return {};
    }
    while (!id.empty() && id.back() == ' ') id.pop_back();
    return id;
}

inline std::optional<int> pressureFeet(int code) {
    if (code & 16) return 25 * ((code >> 5) * 16 + (code & 15)) - 1000;

    // Q=0. Reorder the Gillham code, then unroll the two Gray counters.
    const auto gray = [code](std::initializer_list<int> order) {
        int value = 0;
        for (const int bit : order) {
            const int next = (value ^ (code >> bit)) & 1;
            value = (value << 1) | next;
        }
        return value;
    };
    const int coarse = gray({2, 0, 10, 8, 6, 5, 3, 1}); // D2 D4 A1 A2 A4 B1 B2 B4
    int fine = gray({11, 9, 7});                       // C1 C2 C4
    if (fine == 0 || fine == 5 || fine == 6) return {};
    if (fine == 7) fine = 5;
    if (coarse % 2) fine = 6 - fine;
    return 500 * coarse + 100 * fine - 1300;
}

struct Position {
    double lat, lon;
};

struct Cpr {
    double lat, lon; // fractions of an airborne CPR grid cell
    std::uint64_t sample;
};

inline int longitudeZones(double lat) {
    if (lat == 0) return 59;
    if (std::abs(lat) >= 87) return std::abs(lat) == 87 ? 2 : 1;
    const double c = std::cos(lat * pi / 180);
    const double angle = std::acos(1 - (1 - std::cos(pi / 30)) / (c * c));
    return (std::min)(59, int(std::floor(2 * pi / angle)));
}

inline std::optional<Position> airborne(const Cpr& even, const Cpr& odd) {
    const auto mod = [](int x, int n) { return (x % n + n) % n; };
    const int j = int(std::floor(59 * even.lat - 60 * odd.lat + 0.5));
    const auto latitude = [&](int n, double fraction) {
        const double lat = 360.0 / n * (mod(j, n) + fraction);
        return lat >= 270 ? lat - 360 : lat;
    };
    const double lat0 = latitude(60, even.lat), lat1 = latitude(59, odd.lat);
    if (std::abs(lat0) > 90 || std::abs(lat1) > 90) return {};
    const int zones = longitudeZones(lat0);
    if (zones != longitudeZones(lat1)) return {};
    const bool useOdd = odd.sample > even.sample;
    const int m = int(std::floor((zones - 1) * even.lon - zones * odd.lon + 0.5));
    const int n = (std::max)(1, zones - int(useOdd));
    const double lon = 360.0 / n * (mod(m, n) + (useOdd ? odd.lon : even.lon));
    return Position{useOdd ? lat1 : lat0, lon >= 180 ? lon - 360 : lon};
}

struct Report {
    int address;
    std::string id;
    std::optional<int> alt, speed, roc;
    std::optional<double> track;
    std::optional<Position> position;
};

inline Report fields(const Frame& frame) {
    Report r{};
    r.address = bits(frame, 9, 24);
    const int type = bits(frame, 33, 5);
    if (type >= 1 && type <= 4) r.id = callsign(frame);
    // Only use pressure altitude for alt. Keep geometric height separate.
    if (type == 0 || (type >= 9 && type <= 18)) r.alt = pressureFeet(bits(frame, 41, 12));
    if (type != 19) return r;
    const int subtype = bits(frame, 38, 3);
    if (subtype < 1 || subtype > 4) return r;
    const int vertical = bits(frame, 70, 9);
    if (vertical) r.roc = (bits(frame, 69, 1) ? -64 : 64) * (vertical - 1);
    // Airspeed and magnetic heading (subtypes 3/4) aren't ground vectors.
    if (subtype > 2) return r;
    const int ew = bits(frame, 47, 10), ns = bits(frame, 58, 10);
    if (!ew || !ns) return r;
    const int x = (bits(frame, 46, 1) ? -1 : 1) * (ew - 1);
    const int y = (bits(frame, 57, 1) ? -1 : 1) * (ns - 1);
    r.speed = int(std::lround(std::hypot(x, y) * (subtype == 2 ? 4 : 1)));
    if (x || y) r.track = std::fmod(std::atan2(x, y) * 180 / pi + 360, 360);
    return r;
}

inline std::string json(const Report& r) {
    std::ostringstream out;
    out.imbue(std::locale::classic());
    out << "{\"hex\":\"" << std::hex << std::uppercase << std::setfill('0')
        << std::setw(6) << r.address << '"' << std::dec << std::fixed;
    if (!r.id.empty()) out << ",\"callsign\":\"" << r.id << '"';
    if (r.alt) out << ",\"alt\":" << *r.alt;
    if (r.speed) out << ",\"speed\":" << *r.speed;
    if (r.track) out << ",\"track\":" << std::setprecision(2) << *r.track;
    if (r.roc) out << ",\"roc\":" << *r.roc;
    if (r.position) out << std::setprecision(6) << ",\"lat\":" << r.position->lat
                        << ",\"lon\":" << r.position->lon;
    out << '}';
    return out.str();
}

// Cache only airborne CPR halves. Time follows sample offsets, including
// during offline playback. Don't attach stale fixes to unrelated updates.
class Positions {
    using Pair = std::array<std::optional<Cpr>, 2>;
    std::unordered_map<int, Pair> cache;
    std::uint64_t lastSweep = 0;

public:
    Report observe(const Frame& validFrame, std::uint64_t sample) {
        Report report = fields(validFrame);
        const int type = bits(validFrame, 33, 5);
        if (type < 9 || type == 19 || type > 22) return report;

        const auto fresh = [sample](const std::optional<Cpr>& c) {
            return c && sample - c->sample <= 10 * rate;
        };
        if (sample - lastSweep >= rate) {
            for (auto it = cache.begin(); it != cache.end();) {
                if (!fresh(it->second[0]) && !fresh(it->second[1])) it = cache.erase(it);
                else ++it;
            }
            lastSweep = sample;
        }
        if (cache.size() >= 4096 && !cache.count(report.address)) return report;
        auto& pair = cache[report.address];
        pair[bits(validFrame, 54, 1)] = Cpr{bits(validFrame, 55, 17) / 131072.0,
                                           bits(validFrame, 72, 17) / 131072.0, sample};
        if (fresh(pair[0]) && fresh(pair[1])) report.position = airborne(*pair[0], *pair[1]);
        return report;
    }
};

constexpr int frameSamples = 288; // 8 us preamble + 112 us payload at 2.4 MS/s

inline bool preamble(const float* m) {
    // Four 0.5 us pulses at 0, 1, 3.5 and 4.5 us. Each peak can straddle
    // two samples. Compare them with the gaps inside this same preamble.
    const float a = (std::max)(m[0], m[1]), b = (std::max)(m[2], m[3]);
    const float c = (std::max)(m[8], m[9]), d = (std::max)(m[10], m[11]);
    const float quiet = (m[4]+m[5]+m[6]+m[7]+m[13]+m[14]+m[15]+m[16]+m[17]) / 9;
    const float peak = (a + b + c + d) * 0.25f;
    if (peak <= 2 * quiet) return false;
    const float floor = (std::max)(quiet, peak * 0.3f);
    return a > floor && b > floor && c > floor && d > floor &&
           (std::min)(m[1], m[2]) + (std::min)(m[9], m[10]) < 1.5f * peak;
}

// Express time in twelfths of a microsecond. Each sample spans five ticks
// and a bit spans twelve. Integrate the leading six ticks minus the trailing
// six. Try three pulse shapes to allow for front-end filtering. The first
// uses exact overlaps. The others taper edges or compare just the centers.
using Kernel = std::array<std::array<int, 4>, 5>;
constexpr Kernel shapes[] = {
    {{{5,-3,-2,0}, {4,-1,-3,0}, {3,1,-4,0}, {2,3,-5,0}, {1,5,-5,-1}}},
    {{{6,-4,-2,0}, {6,-1,-5,0}, {5,1,-6,0}, {2,4,-6,0}, {0,1,-1,0}}},
    {{{1,-1,0,0}, {1,0,-1,0}, {1,0,-1,0}, {0,1,-1,0}, {0,1,-1,0}}}
};

inline bool one(const float* magnitude, int tick, const Kernel& kernel) {
    const int i = tick / 5;
    const auto* m = magnitude + i;
    // At a late phase only a fraction of the last sample would be outside
    // the window. Hold its edge value so exactly 288 samples suffice.
    const auto& k = kernel[tick % 5];
    const int last = frameSamples - 1 - i;
    return k[0]*m[0] + k[1]*m[1] + k[2]*m[(std::min)(2,last)] + k[3]*m[(std::min)(3,last)] > 0;
}

inline std::optional<Frame> demodulate(const float* m) {
    if (!preamble(m)) return {};
    for (const auto& shape : shapes) for (int phase : {0, -1, 1, -2, 2}) {
        const auto bit = [&](int n) { return one(m, 96 + phase + 12 * n, shape); };
        if (!bit(0) || bit(1) || bit(2) || bit(3) || !bit(4)) continue; // DF17
        Frame frame{};
        frame[0] = 17 << 3;
        for (int n = 5; n < 112; ++n)
            if (bit(n)) frame[n / 8] |= 1 << (7 - n % 8);
        if (valid(frame)) return frame;
    }
    return {};
}

} // namespace bandshift::adsb

namespace bandshift {

// Own one decoder per uninterrupted, centered 1090 MHz UC8 stream. The
// mirrored ring keeps the current window contiguous across arbitrary reads.
class AdsbDecoder {
    std::array<float, 2 * adsb::frameSamples> envelope{};
    std::uint64_t samples = 0;
    std::uint64_t next = adsb::frameSamples;
    adsb::Positions positions;
    int pending = -1;

public:
    template<class Emit>
    void push(const std::uint8_t* bytes, std::size_t count, Emit&& emit) {
        while (count) {
            if (pending < 0) {
                pending = *bytes++;
                if (!--count) break;
            }
            const float i = pending - 127.5f, q = *bytes++ - 127.5f;
            pending = -1;
            --count;
            const auto index = samples % adsb::frameSamples;
            envelope[index] = envelope[index + adsb::frameSamples] = std::sqrt(i*i + q*q);
            if (++samples < next) continue;
            if (auto frame = adsb::demodulate(envelope.data() + index + 1)) {
                next = samples + 8; // avoid duplicates on adjacent phase candidates
                emit(adsb::json(positions.observe(*frame, samples)));
            }
        }
    }
};
} // namespace bandshift
