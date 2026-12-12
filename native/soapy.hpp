#pragma once

#include "hardware.hpp"

namespace bandshift {

// SoapySDR 0.8 C ABI. One receive channel, CF32 stream, no TX entry points.
// https://github.com/pothosware/SoapySDR/tree/soapy-sdr-0.8.1/include/SoapySDR
class Soapy {
    static constexpr int rx = 1, timeout = -1, overflow = -4;
    struct Device;
    struct Stream;
    struct Args { size_t size; char** keys; char** vals; };
    const Options& cfg;
    Library lib;
    Device* dev = nullptr;
    Stream* stream = nullptr;
    bool active = false;
    int stalls = 0;
    std::vector<float> scratch;
    int (*unmake)(Device*) = lib.get<int(Device*)>("SoapySDRDevice_unmake");
    int (*close)(Device*,Stream*) = lib.get<int(Device*,Stream*)>("SoapySDRDevice_closeStream");
    int (*deactivate)(Device*,Stream*,int,long long) =
        lib.get<int(Device*,Stream*,int,long long)>("SoapySDRDevice_deactivateStream");
    int (*readStream)(Device*,Stream*,void* const*,size_t,int*,long long*,long) =
        lib.get<int(Device*,Stream*,void* const*,size_t,int*,long long*,long)>("SoapySDRDevice_readStream");

    void status() const {
        if (!lib.get<int()>("SoapySDRDevice_lastStatus")()) return;
        const char* e = lib.get<const char*()>("SoapySDRDevice_lastError")();
        throw std::runtime_error(e ? e : "SoapySDR operation failed");
    }

    // Keep user-supplied setup strings limited to device selection. In
    // particular, never pass a driver-specific setting for powering antennas.
    void validateArgs() const {
        size_t pos = 0;
        while (pos < cfg.args.size()) {
            auto end = cfg.args.find(',',pos);
            auto item = cfg.args.substr(pos,end-pos);
            auto eq = item.find('=');
            check(eq != std::string::npos && eq+1 < item.size(), "expected driver=...,serial=...");
            auto key = item.substr(0,eq);
            key.erase(std::remove(key.begin(),key.end(),' '),key.end());
            check(key=="driver" || key=="serial" || key=="label" || key=="device" ||
                  key=="index" || key=="bus" || key=="addr", "unsupported SoapySDR selector");
            check(item.find_first_of("\r\n;") == std::string::npos, "invalid SoapySDR selector");
            if (end==std::string::npos) break;
            pos = end+1;
        }
    }

    static Identity identity(const Args& args) {
        std::string name, serial, driver;
        for (size_t i=0; i<args.size; ++i) {
            std::string key = args.keys[i];
            if (key=="label") name = args.vals[i];
            if (key=="serial") serial = args.vals[i];
            if (key=="driver") driver = args.vals[i];
        }
        return {name.empty() ? driver : name, serial};
    }

    Identity discover(bool listing) {
        size_t count = 0;
        auto freeList = lib.get<void(Args*,size_t)>("SoapySDRKwargsList_clear");
        auto raw = lib.get<Args*(const char*,size_t*)>("SoapySDRDevice_enumerateStrArgs")
            (cfg.args.c_str(), &count);
        auto release = [=](Args* a) { freeList(a,count); };
        std::unique_ptr<Args,decltype(release)> list(raw,release);
        status();
        if (listing) {
            for (size_t i=0; i<count; ++i) identity(raw[i]).report(i);
            return {};
        }
        check(count && raw, "no matching SoapySDR device");
        check(count == 1, "multiple receivers match, add a serial number");
        auto id = identity(*raw);
        check(cfg.serial.empty() || id.serial == cfg.serial,"SoapySDR serial mismatch");
        dev = lib.get<Device*(const Args*)>("SoapySDRDevice_make")(raw);
        status();
        check(dev, "cannot open SoapySDR receiver");
        return id;
    }

    std::string gain() {
        auto agc = lib.get<bool(const Device*,int,size_t)>("SoapySDRDevice_hasGainMode")(dev,rx,0);
        status();
        if (agc) {
            check(!lib.get<int(Device*,int,size_t,bool)>("SoapySDRDevice_setGainMode")
                (dev,rx,0,!cfg.gain), "SoapySDR rejected gain mode");
            bool automatic = lib.get<bool(const Device*,int,size_t)>("SoapySDRDevice_getGainMode")(dev,rx,0);
            status();
            check(automatic==!cfg.gain,"SoapySDR gain mode mismatch");
        } else check(cfg.gain.has_value(), "automatic gain unavailable, select manual gain");
        if (!cfg.gain) return "\"auto\"";
        check(!lib.get<int(Device*,int,size_t,double)>("SoapySDRDevice_setGain")(dev,rx,0,*cfg.gain),
              "SoapySDR rejected manual gain");
        double actual = lib.get<double(const Device*,int,size_t)>("SoapySDRDevice_getGain")(dev,rx,0);
        status();
        check(std::isfinite(actual), "invalid SoapySDR gain readback");
        return std::to_string(actual);
    }

    void activate() {
        check(!lib.get<int(Device*,Stream*,int,long long,size_t)>("SoapySDRDevice_activateStream")
              (dev,stream,0,0,0), "could not start SoapySDR stream");
        active = true;
    }

public:
    explicit Soapy(const Options& o) : cfg(o), lib(o.dll) {
        const char* abi = lib.get<const char*()>("SoapySDR_getABIVersion")();
        check(abi && std::strcmp(abi,"0.8")==0, "expected SoapySDR 0.8 ABI");
        check(!cfg.direct,"direct Q sampling requires the native RTL-SDR source");
        validateArgs();
    }

    ~Soapy() {
        if (active) deactivate(dev,stream,0,0);
        if (stream) close(dev,stream);
        if (dev) unmake(dev);
    }

    void list() { discover(true); }

    void start() {
        auto id = discover(false);
        check(!lib.get<int(Device*,int,size_t,double)>("SoapySDRDevice_setSampleRate")
              (dev,rx,0,sampleRate), "SoapySDR rejected 2.4 MS/s");
        uint32_t actual = retune(cfg.frequency);
        auto applied = gain();
        size_t channel = 0;
        stream = lib.get<Stream*(Device*,int,const char*,const size_t*,size_t,const Args*)>
            ("SoapySDRDevice_setupStream")(dev,rx,"CF32",&channel,1,nullptr);
        status();
        check(stream,"SoapySDR requires an RX CF32 stream");
        activate();
        ready(cfg,id,actual,applied);
    }

    uint32_t retune(uint32_t hz) {
        if (active) {
            check(!deactivate(dev,stream,0,0),"SoapySDR could not pause for tuning");
            active = false;
        }
        check(!lib.get<int(Device*,int,size_t,double,const Args*)>("SoapySDRDevice_setFrequency")
              (dev,rx,0,hz,nullptr), "SoapySDR rejected frequency");
        double actual = lib.get<double(const Device*,int,size_t)>("SoapySDRDevice_getFrequency")(dev,rx,0);
        status();
        double rate = lib.get<double(const Device*,int,size_t)>("SoapySDRDevice_getSampleRate")(dev,rx,0);
        status();
        check(std::abs(rate-sampleRate)<.5 && std::abs(actual-hz)<.5,"SoapySDR tuning readback mismatch");
        if (stream) activate();
        return uint32_t(std::llround(actual));
    }

    size_t read(uint8_t* bytes, size_t n) {
        scratch.resize(n);
        void* data[] = {scratch.data()};
        int flags = 0;
        long long time = 0;
        int count = readStream(dev,stream,data,n/2,&flags,&time,100000);
        if (count==timeout || !count) {
            check(++stalls < 20,"SoapySDR stream timed out");
            return 0;
        }
        check(count!=overflow, "SoapySDR stream overflow, capture interrupted");
        check(count>0 && size_t(count)<=n/2, "SoapySDR read failed");
        stalls = 0;
        for (int i=0; i<2*count; ++i) {
            float x = scratch[i];
            if (!std::isfinite(x)) throw std::runtime_error("invalid SoapySDR sample");
            bytes[i] = uint8_t(std::clamp(128.f + x*128.f,0.f,255.f));
        }
        return size_t(count)*2;
    }
};
} // namespace bandshift
