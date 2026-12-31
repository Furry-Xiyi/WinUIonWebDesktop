#include <windows.h>
#include <roapi.h>
#include <winrt/Windows.ApplicationModel.DataTransfer.h>
#include <winrt/Windows.Foundation.Metadata.h>
#include <cwchar>

namespace dt = winrt::Windows::ApplicationModel::DataTransfer;
using winrt::Windows::Foundation::Metadata::ApiInformation;

struct Apartment {
    HRESULT result{RoInitialize(RO_INIT_SINGLETHREADED)};
    ~Apartment() { if (SUCCEEDED(result)) RoUninitialize(); }
    bool available() const { return SUCCEEDED(result) || result == RPC_E_CHANGED_MODE; }
};

extern "C" __declspec(dllexport) bool __stdcall SupportsClipboardContentOptions() noexcept {
    Apartment apartment;
    if (!apartment.available()) return false;
    try {
        return ApiInformation::IsMethodPresent(L"Windows.ApplicationModel.DataTransfer.Clipboard", L"SetContentWithOptions");
    } catch (...) { return false; }
}

// Called exclusively from the app's focused native Clipboard sample after a
// user-initiated copy. This does not modify Windows history/sync settings.
extern "C" __declspec(dllexport) bool __stdcall SetClipboardTextOptions(
    wchar_t const* value, bool allowHistory, bool allowRoaming) noexcept {
    if (!value || !*value || wcsnlen_s(value, 65537) > 65536) return false;
    Apartment apartment;
    if (!apartment.available()) return false;
    try {
        dt::DataPackage data;
        data.SetText(winrt::hstring(value));
        dt::ClipboardContentOptions options;
        options.IsAllowedInHistory(allowHistory);
        options.IsRoamable(allowRoaming);
        return dt::Clipboard::SetContentWithOptions(data, options);
    } catch (...) { return false; }
}
