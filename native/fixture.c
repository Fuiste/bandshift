// In-memory drivers for the worker tests. Never links to a USB or RF library.
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#define api __declspec(dllexport)
#define expect(predicate) do { if (!(predicate)) { \
    fprintf(stderr,"fixture invariant failed: %s\n",#predicate); abort(); } } while(0)

static unsigned int opened, active, tuned, sample_rate, direct, bias, manual, gain;
static void* device = &opened;
static void* stream = &active;
static int open_device(void) {
    expect(!opened);
    opened = 1;
    return 0;
}
static int close_device(void* d) {
    expect(d == device && opened && !active);
    opened = 0;
    fputs("closed\n", stderr);
    return 0;
}

api uint32_t rtlsdr_get_device_count(void) { return 1; }
api int rtlsdr_get_device_usb_strings(uint32_t i, char* vendor, char* model, char* serial) {
    expect(i == 0);
    strcpy(vendor,"Fixture");
    strcpy(model,"RTL");
    strcpy(serial,"A123");
    return 0;
}
api int rtlsdr_get_usb_strings(void* d, char* v, char* m, char* s) {
    expect(d == device);
    return rtlsdr_get_device_usb_strings(0,v,m,s);
}
api int rtlsdr_open(void** d, uint32_t i) {
    if (i != 0) return -1;
    *d = device;
    return open_device();
}
api int rtlsdr_close(void* d) { return close_device(d); }
api int rtlsdr_set_bias_tee(void* d, int enabled) {
    expect(d == device && !enabled);
    bias = 1;
    return 0;
}
api int rtlsdr_set_direct_sampling(void* d,int q) { direct = q; return 0; }
api int rtlsdr_get_direct_sampling(void* d) { return direct; }
api int rtlsdr_set_tuner_gain_mode(void* d, int m) { expect(!direct); manual = m; return 0; }
api int rtlsdr_get_tuner_gains(void* d,int* table) {
    int steps[] = {0, 77, 328, 496};
    if (table) memcpy(table,steps,sizeof steps);
    return 4;
}
api int rtlsdr_set_tuner_gain(void* d,int g) { expect(manual); gain = g; return 0; }
api int rtlsdr_get_tuner_gain(void* d) { return gain; }
api int rtlsdr_set_sample_rate(void* d,uint32_t hz) { sample_rate = hz; return 0; }
api uint32_t rtlsdr_get_sample_rate(void* d) { return sample_rate; }
api int rtlsdr_set_center_freq(void* d,uint32_t hz) { tuned = hz; return 0; }
api uint32_t rtlsdr_get_center_freq(void* d) { return tuned == 12345678 ? 0 : tuned; }
api int rtlsdr_reset_buffer(void* d) { expect(bias && tuned); return 0; }
api int rtlsdr_read_sync(void* d, void* data, int n, int* count) {
    expect(bias && sample_rate == 2400000 && tuned && n%512 == 0);
    memset(data,127,n);
    *count = n;
    return 0;
}

typedef struct { size_t size; char** keys; char** vals; } args;
static char *keys[] = {"driver","serial"}, *values[] = {"fixture","B123"};
static args found = {2,keys,values};
api const char* SoapySDR_getABIVersion(void) { return "0.8"; }
api int SoapySDRDevice_lastStatus(void) { return 0; }
api args* SoapySDRDevice_enumerateStrArgs(const char* query, size_t* count) {
    *count = !strcmp(query,"driver=fixture") ? 1 : 0;
    return *count ? &found : NULL;
}
api void SoapySDRKwargsList_clear(args* a, size_t n) { expect(n==1 && a==&found); }
api void* SoapySDRDevice_make(const args* a) { expect(a==&found); open_device(); return device; }
api int SoapySDRDevice_unmake(void* d) { return close_device(d); }
#define rx void* d, int dir, size_t channel
#define check_rx() expect(d==device && opened && dir==1 && channel==0)
api int SoapySDRDevice_setSampleRate(rx, double rate) { check_rx(); sample_rate = rate; return 0; }
api double SoapySDRDevice_getSampleRate(rx) { check_rx(); return sample_rate; }
api int SoapySDRDevice_setFrequency(rx, double hz, const args* a) {
    check_rx(); expect(!active && a==NULL); tuned = hz; return 0;
}
api double SoapySDRDevice_getFrequency(rx) { check_rx(); return tuned; }
api bool SoapySDRDevice_hasGainMode(rx) { check_rx(); return true; }
api int SoapySDRDevice_setGainMode(rx, bool agc) { check_rx(); manual = !agc; return 0; }
api bool SoapySDRDevice_getGainMode(rx) { check_rx(); return !manual; }
api int SoapySDRDevice_setGain(rx, double g) { check_rx(); expect(manual); gain = g; return 0; }
api double SoapySDRDevice_getGain(rx) { check_rx(); return gain; }
api void* SoapySDRDevice_setupStream(void* d, int dir, const char* fmt,
                                    const size_t* channels, size_t n, const args* a) {
    expect(dir==1 && !strcmp(fmt,"CF32") && n==1 && channels[0]==0 && a==NULL);
    return stream;
}
api int SoapySDRDevice_activateStream(void* d,void* s,int flags,long long t,size_t n) {
    expect(!active && s==stream && !flags && !t && !n);
    active = 1;
    return 0;
}
api int SoapySDRDevice_deactivateStream(void* d,void* s,int flags,long long t) {
    expect(active && s==stream);
    active = 0;
    return 0;
}
api int SoapySDRDevice_closeStream(void* d,void* s) {
    expect(!active && s==stream);
    return 0;
}
api int SoapySDRDevice_readStream(void* d, void* s, void* const* buffers,
                                 size_t n, int* flags, long long* t, long timeout) {
    expect(active && tuned && sample_rate==2400000 && timeout>0);
    if (tuned==99900000) return -4;
    float* iq = buffers[0];
    for (size_t i=0; i<2*n; ++i) iq[i] = (i%2) ? -.5f : .5f;
    return (int)n;
}
