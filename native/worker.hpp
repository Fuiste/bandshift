#pragma once

#ifndef NOMINMAX
#define NOMINMAX
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <cstdio>
#include <cstring>
#include <memory>
#include <optional>
#include "dsp.hpp"
#include "adsb.hpp"
#include "ais.hpp"
#include "weather.hpp"

namespace bandshift {

inline void check(bool ok, const std::string& message) {
    if (!ok) throw std::runtime_error(message);
}

inline std::string utf8(const std::wstring& w) {
    int n = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, w.c_str(), -1, nullptr, 0, nullptr, nullptr);
    check(n>0, "invalid argument encoding");
    std::string s(n, '\0');
    WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, w.c_str(), -1, s.data(), n, nullptr, nullptr);
    s.resize(n-1);
    return s;
}

inline std::string quote(const std::string& s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') out += '\\';
        out += c < 32 ? '?' : char(c);
    }
    return out + '"';
}

inline void emit(const std::string& line) {
    check(std::fwrite(line.data(),1,line.size(),stdout) == line.size()
            && std::putchar('\n') != EOF && std::fflush(stdout)==0, "output pipe closed");
}

inline std::string base64(const void* bytes, size_t n) {
    constexpr char abc[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const uint8_t* p = static_cast<const uint8_t*>(bytes);
    std::string out((n+2)/3*4, '=');
    for (size_t i = 0, j = 0; i < n; i += 3) {
        unsigned v = (unsigned(p[i]) << 16)
                   | ((i+1 < n ? p[i+1] : 0) << 8)
                   | (i+2 < n ? p[i+2] : 0);
        out[j++] = abc[v>>18];
        out[j++] = abc[(v>>12)&63];
        if (i+1 < n) out[j++] = abc[(v>>6)&63];
        if (i+2 < n) out[j++] = abc[v&63];
    }
    return out;
}

inline double number(const std::string& s, double min, double max, bool integer = true) {
    char* end;
    double n = std::strtod(s.c_str(), &end);
    check(!s.empty() && end == s.data()+s.size() && n >= min && n <= max
            && (!integer || std::floor(n)==n), "numeric argument out of range");
    return n;
}

struct Options {
    std::string source = "stdin", args, serial;
    std::wstring dll;
    Mode mode = Mode::WFM;
    uint32_t frequency = 94900000, index = 0;
    int direct = 0, offset = 0, width = 0;
    double squelch = -100;
    std::optional<double> gain;
    bool list = false, iq = false;
};

inline Options parse(int argc, wchar_t** argv) {
    Options o;
    for (int i = 1; i < argc; ++i) {
        auto key = utf8(argv[i]);
        if (key == "--list") { o.list = true; continue; }
        if (key == "--iq") { o.iq = true; continue; }
        check(++i < argc, "missing option value");
        auto val = utf8(argv[i]);
        if (key == "--source") o.source = val;
        else if (key == "--mode") {
            for (char& c : val) if (c >= 'a' && c <= 'z') c -= 32;
            o.mode = parseMode(val);
        }
        else if (key == "--freq") o.frequency = uint32_t(number(val, 1, UINT32_MAX));
        else if (key == "--offset") o.offset = int(number(val, -1100000, 1100000));
        else if (key == "--index") o.index = uint32_t(number(val, 0, 65535));
        else if (key == "--serial") o.serial = val;
        else if (key == "--dll") o.dll = argv[i];
        else if (key == "--args") o.args = val;
        else if (key == "--direct") o.direct = int(number(val, 0, 2));
        else if (key == "--gain") {
            if (val == "auto") o.gain.reset();
            else o.gain = number(val, -100, 150, false);
        }
        else if (key == "--bandwidth") o.width = int(number(val,0,2400000));
        else if (key == "--squelch") o.squelch = number(val,-160,0,false);
        else throw std::runtime_error("unknown option");
    }
    o.width = bandwidth(o.mode, o.width);
    check(o.source == "stdin" || o.source == "rtl" || o.source == "soapy", "unknown source");
    check(o.direct == 0 || o.direct == 2, "direct must be 0 or 2 (Q)");
    check(o.mode != Mode::ADSB || o.offset == 0, "ADS-B requires a centered input");
    return o;
}

struct Identity {
    std::string name, serial;
    std::string fields() const {
        return "\"name\":" + quote(name) + ",\"serial\":" + quote(serial);
    }
    void report(size_t i) const {
        emit("{\"type\":\"device\",\"index\":" + std::to_string(i) + "," + fields() + "}");
    }
};

inline void ready(const Options& o, const Identity& id, uint32_t frequency, const std::string& gain) {
    emit("{\"type\":\"ready\",\"source\":" + quote(o.source) + "," + id.fields()
        + ",\"frequency\":" + std::to_string(frequency)
        + ",\"sampleRate\":" + std::to_string(sampleRate)
        + ",\"gain\":" + gain + ",\"direct\":" + std::to_string(o.direct) + "}");
}

// A session owns its filter history. Retuning creates a fresh session.
class Session {
    Spectrum fft;
    std::optional<Demodulator> demod;
    std::optional<AdsbDecoder> adsb;
    std::optional<AisDecoder> ais;
    std::optional<weather::Tower> tower;
    std::array<int16_t,960> pcm{};
    size_t used = 0;
    std::vector<uint8_t> capture;
    bool record;

    void audio() {
        if (used) emit("{\"type\":\"audio\",\"pcm\":\"" + base64(pcm.data(),used*2) + "\"}");
        used = 0;
    }

    void iq() {
        if (!capture.empty())
            emit("{\"type\":\"iq\",\"data\":\"" + base64(capture.data(),capture.size()) + "\"}");
        capture.clear();
    }

public:
    explicit Session(const Options& o) : record(o.iq) {
        if (o.mode == Mode::ADSB) adsb.emplace();
        else if (o.mode != Mode::IQ) demod.emplace(o.mode, o.width, o.offset, o.squelch);
        if (o.mode == Mode::NFM && (o.frequency == 161975000 ||
                o.frequency == 162000000 || o.frequency == 162025000))
            ais.emplace(sampleRate, double(o.frequency) - o.offset);
        if (o.mode == Mode::NFM && o.frequency == 433920000) tower.emplace(o.offset);
        if (record) capture.reserve(131072);
    }

    void push(const uint8_t* bytes, size_t n) {
        check(n%2 == 0, "truncated iq sample");
        if (adsb) adsb->push(bytes, n, [](const std::string& json) {
            emit("{\"type\":\"adsb\"," + json.substr(1));
        });
        if (ais) ais->push(bytes, n, [](const std::string& json) {
            emit("{\"type\":\"ais\"," + json.substr(1));
        });
        if (record) {
            for (size_t pos = 0; pos < n;) {
                auto count = std::min(n-pos, 131072-capture.size());
                capture.insert(capture.end(), bytes+pos, bytes+pos+count);
                pos += count;
                if (capture.size()==131072) iq();
            }
        }
        for (size_t i = 0; i < n; i+=2) {
            IQ x{(bytes[i]-127.5f)/128.f, (bytes[i+1]-127.5f)/128.f};
            if (tower) {
                if (auto obs = tower->push(x)) {
                    emit(std::string("{\"type\":\"sensor\",\"protocol\":\"AcuRite 00592TXR\",\"id\":\"")
                        + obs->channel + "-" + std::to_string(obs->id) + "\",\"celsius\":"
                        + std::to_string(obs->tenths/10.) + ",\"humidity\":"
                        + std::to_string(obs->humidity) + "}");
                }
            }
            if (fft.push(x)) {
                Spectrum::Bins bins;
                float peak = fft.read(bins);
                emit("{\"type\":\"spectrum\",\"peak\":" + std::to_string(peak)
                    + ",\"bins\":\"" + base64(bins.data(),bins.size()) + "\"}");
            }
            if (demod && demod->push(x,pcm[used]) && ++used == pcm.size()) audio();
        }
    }

    void finish() { audio(); iq(); }
};
} // namespace bandshift
