#pragma once

#include "worker.hpp"

namespace bandshift {

// The station must choose the complete driver path. Exclude the working
// directory from the dependency search, but allow adjacent vendor DLLs.
class Library {
    HMODULE module = nullptr;
public:
    explicit Library(const std::wstring& path) {
        check(path.size() > 3 && path[1] == L':' && (path[2]==L'\\' || path[2]==L'/'),
              "provide an absolute local driver path via --dll");
        module = LoadLibraryExW(path.c_str(), nullptr,
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);
        if (!module) throw std::runtime_error("cannot load receiver driver (Windows "
            + std::to_string(GetLastError()) + ")");
    }
    Library(const Library&) = delete;
    Library& operator=(const Library&) = delete;
    ~Library() { FreeLibrary(module); }

    template<typename Fn> Fn* get(const char* name, bool required = true) const {
        auto sym = GetProcAddress(module, name);
        if (required && !sym) throw std::runtime_error(std::string("missing driver export: ") + name);
        return reinterpret_cast<Fn*>(sym);
    }
};

// Hardware control messages use the station's stdin pipe, polled between
// bounded reads. Closing the pipe also ends capture, including on parent exit.
class Controls {
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    std::string pending;
public:
    std::optional<uint32_t> poll() {
        DWORD available = 0;
        if (!PeekNamedPipe(in,nullptr,0,nullptr,&available,nullptr)) {
            if (GetLastError()==ERROR_BROKEN_PIPE) return 0;
            check(false, "hardware control requires a pipe on stdin");
        }
        if (available) {
            char block[256];
            DWORD n = 0;
            check(ReadFile(in, block, std::min<DWORD>(available,sizeof(block)), &n,nullptr),
                  "control read failed");
            pending.append(block,n);
        }
        size_t end = pending.find('\n');
        check((end == std::string::npos ? pending.size() : end) <= 64, "oversized command");
        if (end == std::string::npos) return {};
        std::string cmd = pending.substr(0,end);
        pending.erase(0,end+1);
        if (!cmd.empty() && cmd.back() == '\r') cmd.pop_back();
        if (cmd == "stop") return 0;
        check(cmd.rfind("freq ",0)==0, "unknown control command");
        return uint32_t(number(cmd.substr(5),1,UINT32_MAX));
    }
};

template<class Radio>
void capture(const Options& o) {
    Radio rx(o);
    if (o.list) return rx.list();
    Controls controls;
    auto session = std::make_unique<Session>(o);
    rx.start();
    std::array<uint8_t,32768> block;
    for (;;) {
        if (auto frequency = controls.poll()) {
            if (!*frequency) break;
            session->finish();
            auto verified = rx.retune(*frequency);
            auto updated = o;
            updated.frequency = verified;
            session = std::make_unique<Session>(updated);
            emit("{\"type\":\"tuned\",\"frequency\":" + std::to_string(verified) + "}");
        }
        auto n = rx.read(block.data(),block.size());
        if (n) session->push(block.data(),n);
    }
    session->finish();
}
} // namespace bandshift
