#include "ais.hpp"
#include <cstdlib>
#include <iostream>
#include <vector>

namespace {
using namespace bandshift::ais;
using Bytes = std::vector<Byte>;

void check(bool ok, const char* what) {
    if (!ok) {
        std::cerr << "failed: " << what << '\n';
        std::exit(1);
    }
}

Bytes parse(const std::string& hex) {
    Bytes bytes;
    for (std::size_t i = 0; i < hex.size(); i += 2)
        bytes.push_back(Byte(std::stoi(hex.substr(i, 2), nullptr, 16)));
    return bytes;
}

// GPSD's single and multi-fragment AIVDM examples, unarmored. FCS bytes
// independently generated with Python binascii.crc_hqx and bit reversal.
// https://gpsd.gitlab.io/gpsd/AIVDM.html
const auto position = parse("0471db85a1400005cff1fa1b3a2441fe5a9e0246d844a8");
const auto ship = parse("14580591c001999a517101e76df4354b8d2540c814c300000000000000632d16"
                        "8a28444800f131415143050000000000000000000074af");
// Constructed class B messages with missing fields and JSON-sensitive text.
const auto unavailable = parse("4802f1853803ff33c8d603412140e10ff8000000008c29");
const auto extended = parse("4c02f18538004b2330ca065adb804b03c0000c41381800000000000000000000"
                            "000000000000003f1d");
const auto staticA = parse("6002f185380813844c8246520820800000000000c854");

Bytes levels(const Bytes& bytes) {
    std::string bits = "01010101010101010101010101111110";
    int ones = 0;
    for (auto byte : bytes) {
        for (int i = 0; i < 8; ++i) {
            const bool one = byte & (1 << i);
            bits += one ? '1' : '0';
            ones = one ? ones + 1 : 0;
            if (ones == 5) {
                bits += '0';
                ones = 0;
            }
        }
    }
    bits += "01111110";
    Bytes encoded;
    bool high = false;
    for (auto bit : bits) {
        if (bit == '0') high = !high;
        encoded.push_back(high);
    }
    return encoded;
}

std::string readFrame(const Bytes& bytes) {
    Framer framer;
    std::string value;
    for (auto level : levels(bytes)) {
        if (auto r = framer.symbol(level)) {
            check(value.empty(), "only one report");
            value = json(*r);
        }
    }
    return value;
}

void messages() {
    check(readFrame(position) ==
          R"({"mmsi":"477553000","lat":47.582833,"lon":-122.345833,"speed":0.0,"track":51.0,"heading":181})",
          "type 1, signed longitude and zero speed");
    check(readFrame(ship) == R"({"mmsi":"369190000","name":"MT.MITCHELL"})", "type 5");
    check(readFrame(unavailable) == R"({"mmsi":"012345678"})", "type 18 sentinels");
    check(readFrame(extended) ==
          R"({"mmsi":"012345678","name":"A\"B\\C","lat":-46.000000,"lon":123.000000,"speed":7.5,"track":120.0,"heading":120})",
          "type 19, escaped name and signed latitude");
    check(readFrame(staticA) == R"({"mmsi":"012345678","name":"BANDSHIFT"})", "type 24A");
    for (std::size_t i = 0; i < position.size() * 8; ++i) {
        auto bad = position;
        bad[i / 8] ^= 1 << (i % 8);
        check(readFrame(bad).empty(), "reject corrupted payload or checksum");
    }
}
} // namespace

int main() {
    messages();
    std::cout << "AIS decoder tests passed\n";
}
