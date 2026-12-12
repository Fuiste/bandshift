#pragma once

#include "hardware.hpp"

namespace bandshift {

// librtlsdr C API. The only bias-tee command we issue is power off.
// https://github.com/osmocom/rtl-sdr/blob/master/include/rtl-sdr.h
class Rtl {
    struct Device;
    const Options& cfg;
    Library lib;
    Device* dev = nullptr;
    int (*close)(Device*) = lib.get<int(Device*)>("rtlsdr_close");
    int (*readSync)(Device*,void*,int,int*) =
        lib.get<int(Device*,void*,int,int*)>("rtlsdr_read_sync");

    Identity identity(uint32_t index) const {
        char vendor[256]{}, model[256]{}, serial[256]{};
        int code = dev
            ? lib.get<int(Device*,char*,char*,char*)>("rtlsdr_get_usb_strings")(dev,vendor,model,serial)
            : lib.get<int(uint32_t,char*,char*,char*)>("rtlsdr_get_device_usb_strings")(index,vendor,model,serial);
        vendor[255] = model[255] = serial[255] = 0;
        if (dev) check(code==0,"cannot read RTL-SDR identity");
        std::string name = vendor;
        if (*model) name += (name.empty() ? "" : " ") + std::string(model);
        if (name.empty()) {
            auto generic = lib.get<const char*(uint32_t)>("rtlsdr_get_device_name")(index);
            name = generic ? generic : "RTL-SDR";
        }
        return {name,serial};
    }

    int direct() const { return lib.get<int(Device*)>("rtlsdr_get_direct_sampling")(dev); }

    std::string gain() const {
        if (cfg.direct) return "null";
        check(lib.get<int(Device*,int)>("rtlsdr_set_tuner_gain_mode")(dev,cfg.gain ? 1 : 0) == 0,
              "RTL-SDR rejected gain mode");
        if (!cfg.gain) return "\"auto\"";
        auto get = lib.get<int(Device*,int*)>("rtlsdr_get_tuner_gains");
        int count = get(dev,nullptr);
        check(count > 0 && count <= 1024, "no RTL-SDR gains available");
        std::vector<int> gains(count);
        check(get(dev,gains.data()) == count, "RTL-SDR gain list changed");
        int target = int(std::lround(*cfg.gain * 10));
        auto nearest = *std::min_element(gains.begin(),gains.end(),
            [target](int a, int b) { return std::abs(a-target) < std::abs(b-target); });
        check(lib.get<int(Device*,int)>("rtlsdr_set_tuner_gain")(dev,nearest)==0,
              "RTL-SDR rejected gain");
        int actual = lib.get<int(Device*)>("rtlsdr_get_tuner_gain")(dev);
        check(actual == nearest, "RTL-SDR gain readback mismatch");
        return std::to_string(actual/10.);
    }

public:
    explicit Rtl(const Options& o) : cfg(o), lib(o.dll) {}
    ~Rtl() { if (dev) close(dev); }

    void list() const {
        uint32_t count = lib.get<uint32_t()>("rtlsdr_get_device_count")();
        for (uint32_t i=0; i<count; ++i) identity(i).report(i);
    }

    void start() {
        Device* opened = nullptr;
        check(lib.get<int(Device**,uint32_t)>("rtlsdr_open")(&opened,cfg.index)==0 && opened,
              "cannot open RTL-SDR, check USB driver or close other receivers");
        dev = opened;
        auto id = identity(cfg.index);
        check(cfg.serial.empty() || id.serial == cfg.serial, "RTL-SDR serial mismatch");
        if (auto bias = lib.get<int(Device*,int)>("rtlsdr_set_bias_tee",false))
            check(bias(dev,0)==0, "could not disable bias power");
        if (direct()!=cfg.direct)
            check(lib.get<int(Device*,int)>("rtlsdr_set_direct_sampling")(dev,cfg.direct)==0,
                  "RTL-SDR rejected input path");
        check(lib.get<int(Device*,uint32_t)>("rtlsdr_set_sample_rate")(dev,sampleRate)==0,
              "RTL-SDR rejected 2.4 MS/s");
        auto frequency = retune(cfg.frequency);
        auto appliedGain = gain();
        ready(cfg,id,frequency,appliedGain);
    }

    uint32_t retune(uint32_t hz) {
        check(lib.get<int(Device*,uint32_t)>("rtlsdr_set_center_freq")(dev,hz)==0,
              "RTL-SDR rejected frequency");
        uint32_t actual = lib.get<uint32_t(Device*)>("rtlsdr_get_center_freq")(dev);
        check(actual==hz && direct()==cfg.direct &&
              lib.get<uint32_t(Device*)>("rtlsdr_get_sample_rate")(dev)==sampleRate,
              "RTL-SDR tuning readback mismatch");
        check(lib.get<int(Device*)>("rtlsdr_reset_buffer")(dev)==0,"RTL-SDR buffer reset failed");
        return actual;
    }

    size_t read(uint8_t* bytes, size_t n) {
        int read = 0;
        check(readSync(dev,bytes,int(n),&read)==0 && read > 0 && size_t(read) <= n,
              "RTL-SDR read failed or receiver disconnected");
        return size_t(read);
    }
};
} // namespace bandshift
