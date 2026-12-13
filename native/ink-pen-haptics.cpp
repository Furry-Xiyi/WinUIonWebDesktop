#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <roapi.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Devices.Input.h>
#include <winrt/Windows.Devices.Haptics.h>
#include <unordered_map>

using winrt::Windows::Devices::Input::PenDevice;
using winrt::Windows::Devices::Haptics::KnownSimpleHapticsControllerWaveforms;
using winrt::Windows::Devices::Haptics::SimpleHapticsController;
using winrt::Windows::Devices::Haptics::SimpleHapticsControllerFeedback;

namespace {
struct PenContact {
    UINT32 id{};
    UINT32 stroke{};
    ULONGLONG pressedAt{};
    PenDevice pen{nullptr};
    SimpleHapticsController controller{nullptr};
};

thread_local std::unordered_map<HWND, PenContact> windows;
thread_local HHOOK messageHook{};
thread_local bool initializedApartment{};

void Stop(PenContact& contact) noexcept {
    if (contact.controller) {
        try { contact.controller.StopFeedback(); } catch (...) {}
        contact.controller = nullptr;
    }
    contact.stroke = 0;
}

LRESULT CALLBACK ObserveMessages(int code, WPARAM remove, LPARAM data) noexcept {
    // Observe only this Electron UI thread. Do not modify or consume messages.
    if (code == HC_ACTION && remove == PM_REMOVE && data) {
        const auto& message = *reinterpret_cast<const MSG*>(data);
        switch (message.message) {
        case WM_POINTERDOWN:
        case WM_POINTERUP:
        case WM_POINTERLEAVE:
        case WM_POINTERCAPTURECHANGED:
        case WM_POINTERUPDATE: {
            const auto root = GetAncestor(message.hwnd, GA_ROOT);
            const auto window = windows.find(root);
            if (window == windows.end()) break;
            const auto id = GET_POINTERID_WPARAM(message.wParam);
            auto& contact = window->second;
            if (message.message == WM_POINTERDOWN) {
                POINTER_INPUT_TYPE type{};
                if (GetPointerType(id, &type) && type == PT_PEN) {
                    Stop(contact);
                    contact.id = id;
                    contact.pressedAt = GetTickCount64();
                    contact.pen = nullptr;
                    // Resolve the OS pointer while its native input message is current.
                    try { contact.pen = PenDevice::GetFromPointerId(id); } catch (...) {}
                }
            } else if (contact.id == id &&
                       (message.message != WM_POINTERUPDATE || IS_POINTER_FLAG_SET_WPARAM(message.wParam, POINTER_MESSAGE_FLAG_CANCELED))) {
                Stop(contact);
                contact.id = 0;
                contact.pen = nullptr;
            }
            break;
        }
        default:
            break;
        }
    }
    return CallNextHookEx(messageHook, code, remove, data);
}

uint16_t Waveform(UINT32 tool) {
    switch (tool) {
        case 1: return KnownSimpleHapticsControllerWaveforms::PencilContinuous();
        case 2: return KnownSimpleHapticsControllerWaveforms::ChiselMarkerContinuous();
        case 3: return KnownSimpleHapticsControllerWaveforms::EraserContinuous();
        default: return KnownSimpleHapticsControllerWaveforms::InkContinuous();
    }
}
}

extern "C" __declspec(dllexport) bool WINAPI WatchInkPen(HWND window) noexcept {
    DWORD process{};
    if (GetWindowThreadProcessId(window, &process) != GetCurrentThreadId() || process != GetCurrentProcessId())
        return false;
    try {
        if (!messageHook) {
            const auto apartment = RoInitialize(RO_INIT_SINGLETHREADED);
            if (FAILED(apartment) && apartment != RPC_E_CHANGED_MODE) return false;
            initializedApartment = SUCCEEDED(apartment);
            messageHook = SetWindowsHookExW(WH_GETMESSAGE, ObserveMessages, nullptr, GetCurrentThreadId());
            if (!messageHook) {
                if (initializedApartment) RoUninitialize();
                initializedApartment = false;
                return false;
            }
        }
        windows.try_emplace(window);
        return true;
    } catch (...) { return false; }
}

extern "C" __declspec(dllexport) bool WINAPI BeginInkPen(HWND window, UINT32 stroke, UINT32 tool) noexcept {
    if (!stroke || tool > 3) return false;
    const auto entry = windows.find(window);
    if (entry == windows.end()) return false;
    auto& contact = entry->second;
    if (!contact.id || !contact.pen || contact.stroke || GetTickCount64() - contact.pressedAt > 500) return false;
    try {
        const auto controller = contact.pen.SimpleHapticsController();
        if (!controller) return false;

        const auto selected = Waveform(tool);
        const auto defaultWaveform = KnownSimpleHapticsControllerWaveforms::InkContinuous();
        SimpleHapticsControllerFeedback feedback{nullptr}, fallback{nullptr};
        for (auto const& item : controller.SupportedFeedback()) {
            if (item.Waveform() == selected) { feedback = item; break; }
            if (item.Waveform() == defaultWaveform) fallback = item;
        }
        if (!feedback) feedback = fallback;
        if (!feedback) return false;
        controller.SendHapticFeedback(feedback);
        contact.controller = controller;
        contact.stroke = stroke;
        return true;
    } catch (...) { return false; }
}

extern "C" __declspec(dllexport) void WINAPI EndInkPen(HWND window, UINT32 stroke) noexcept {
    const auto entry = windows.find(window);
    if (entry == windows.end()) return;
    auto& contact = entry->second;
    if (!stroke || contact.stroke == stroke) {
        Stop(contact);
        contact.id = 0;
        contact.pen = nullptr;
    }
}

extern "C" __declspec(dllexport) void WINAPI UnwatchInkPen(HWND window) noexcept {
    EndInkPen(window, 0);
    windows.erase(window);
    if (windows.empty() && messageHook) {
        UnhookWindowsHookEx(messageHook);
        messageHook = nullptr;
        if (initializedApartment) RoUninitialize();
        initializedApartment = false;
    }
}
