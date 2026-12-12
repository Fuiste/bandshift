#include "worker.hpp"
#include "rtl.hpp"
#include "soapy.hpp"
#include <fcntl.h>
#include <io.h>

namespace bandshift {
static void replay(const Options& o) {
    check(!o.list, "stdin has no devices");
    Session session(o);
    ready(o, {"UC8", ""}, o.frequency, "null");
    std::array<uint8_t,32769> block;
    size_t carry = 0;
    for (;;) {
        int bytes = _read(_fileno(stdin), block.data()+carry, 32768);
        check(bytes >= 0, "input pipe failed");
        if (!bytes) break;
        auto n = bytes+carry;
        carry = n%2;
        session.push(block.data(), n-carry);
        if (carry) block[0] = block[n-1];
    }
    session.finish();
    check(!carry, "truncated iq sample");
}
} // namespace bandshift

int wmain(int argc, wchar_t** argv) {
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
    try {
        auto options = bandshift::parse(argc, argv);
        if (options.source == "stdin") bandshift::replay(options);
        else if (options.source == "rtl") bandshift::capture<bandshift::Rtl>(options);
        else if (options.source == "soapy") bandshift::capture<bandshift::Soapy>(options);
        else throw std::runtime_error("unsupported source");
        return 0;
    } catch (const std::exception& e) {
        auto error = "{\"type\":\"error\",\"message\":" + bandshift::quote(e.what()) + "}\n";
        std::fputs(error.c_str(),stdout);
        return 1;
    }
}
