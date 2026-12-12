#pragma once

#include <array>
#include <cmath>
#include <complex>
#include <cstddef>
#include <cstdint>
#include <iomanip>
#include <locale>
#include <optional>
#include <sstream>
#include <string>

// ITU-R M.1371, Annexes 2 and 8. Field offsets use zero-based numbering.
// https://gpsd.gitlab.io/gpsd/AIVDM.html
namespace bandshift::ais {

using Byte = std::uint8_t;

struct Report {
    int mmsi;
    std::string name;
    std::optional<double> lat, lon, speed, course;
    std::optional<int> heading;
};

inline int bits(const Byte* data, int start, int width) {
    int result = 0;
    for (int i = start; i < start + width; ++i)
        result = result * 2 + ((data[i / 8] >> (7 - i % 8)) & 1);
    return result;
}

inline double degrees(const Byte* data, int start, int width) {
    const int value = bits(data, start, width);
    const int sign = 1 << (width - 1);
    return ((value ^ sign) - sign) / 600000.0;
}

inline std::string name(const Byte* data, int start) {
    std::string text;
    for (int i = 0; i < 20; ++i) {
        const int code = bits(data, start + i * 6, 6);
        if (!code) break; // @ padding
        text.push_back(char(code < 32 ? code + 64 : code));
    }
    while (!text.empty() && text.back() == ' ') text.pop_back();
    return text;
}

// CRC-16/X.25 residue over the over-the-air message including its FCS.
inline bool valid(const Byte* data, std::size_t size) {
    unsigned remainder = 0xffff;
    for (std::size_t i = 0; i < size; ++i) {
        remainder ^= data[i];
        for (int j = 0; j < 8; ++j)
            remainder = (remainder >> 1) ^ ((remainder & 1) ? 0x8408 : 0);
    }
    return remainder == 0xf0b8;
}

inline std::optional<Report> decode(const Byte* data, std::size_t size) {
    if (size < 22 || size > 55 || !valid(data, size)) return {};
    const int type = bits(data, 0, 6);
    Report r{};
    r.mmsi = bits(data, 8, 30);
    if (!r.mmsi || r.mmsi > 999999999) return {};
    const bool classA = type >= 1 && type <= 3;
    if (type == 5 && size == 55) {
        r.name = name(data, 112);
    } else if (type == 24 && size <= 23 && bits(data, 38, 2) == 0) {
        r.name = name(data, 40); // part A, sometimes padded to 168 bits
    } else if (((classA || type == 18) && size == 23) || (type == 19 && size == 41)) {
        const int base = classA ? 50 : 46;
        const int speed = bits(data, base, 10);
        const double lon = degrees(data, base + 11, 28);
        const double lat = degrees(data, base + 39, 27);
        const int course = bits(data, base + 66, 12);
        const int heading = bits(data, base + 78, 9);
        if (std::abs(lat) <= 90 && std::abs(lon) <= 180) {
            r.lat = lat;
            r.lon = lon;
        }
        if (speed < 1023) r.speed = speed / 10.0;
        if (course < 3600) r.course = course / 10.0;
        if (heading < 360) r.heading = heading;
        if (type == 19) r.name = name(data, 143);
        return r;
    }
    if (r.name.empty()) return {};
    return r;
}

inline std::string json(const Report& r) {
    std::ostringstream out;
    out.imbue(std::locale::classic());
    out << "{\"mmsi\":\"" << std::setfill('0') << std::setw(9) << r.mmsi << '"' << std::fixed;
    if (!r.name.empty()) out << ",\"name\":" << std::quoted(r.name);
    if (r.lat && r.lon) out << std::setprecision(6) << ",\"lat\":" << *r.lat << ",\"lon\":" << *r.lon;
    if (r.speed) out << std::setprecision(1) << ",\"speed\":" << *r.speed;
    if (r.course) out << std::setprecision(1) << ",\"track\":" << *r.course;
    if (r.heading) out << ",\"heading\":" << *r.heading;
    out << '}';
    return out.str();
}

// The largest report we consume is 424 bits plus 16 FCS bits. Leave room
// for a stuffed zero after every five ones and a closing HDLC flag.
inline std::optional<Report> unstuff(const Byte* raw, int count) {
    std::array<Byte, 55> data{};
    int ones = 0, n = 0;
    for (int i = 0; i < count; ++i) {
        if (ones == 5) {
            if (raw[i]) return {};
            ones = 0;
            continue;
        }
        if (n >= 440) return {};
        ones = raw[i] ? ones + 1 : 0;
        data[n / 8] |= raw[i] << (n % 8); // octets arrive LSB first
        ++n;
    }
    if (ones == 5 || n % 8) return {};
    return decode(data.data(), n / 8);
}

class Framer {
    std::array<Byte, 536> raw{};
    int count = -1;
    unsigned history = 0;
    bool previous = false;

public:
    std::optional<Report> symbol(bool level) {
        const bool bit = level == previous; // NRZI
        previous = level;
        history = (history << 1) | unsigned(bit);
        if ((history & 255) == 0x7e) {
            // Seven flag bits already buffered. Require a portion of the
            // alternating training sequence on an opening flag.
            const int length = count - 7;
            const Byte training = (history >> 8) & 255;
            count = training == 0x55 || training == 0xaa ? 0 : -1;
            if (length >= 176) return unstuff(raw.data(), length);
        } else if (count >= 0) {
            if (count < int(raw.size())) raw[count++] = bit;
            else count = -1;
        }
        return {};
    }
};

} // namespace bandshift::ais
