#include <windows.h>
#include <roapi.h>
#include <winrt/Windows.UI.ViewManagement.h>
#include <array>

using winrt::Windows::UI::ViewManagement::UISettings;
using winrt::Windows::UI::ViewManagement::UIColorType;

extern "C" __declspec(dllexport) bool __stdcall ReadSystemAccentPalette(UINT32* result) noexcept {
    if (!result) return false;
    const HRESULT apartment = RoInitialize(RO_INIT_SINGLETHREADED);
    if (FAILED(apartment) && apartment != RPC_E_CHANGED_MODE) return false;
    const struct ApartmentCleanup {
        bool initialized;
        ~ApartmentCleanup() { if (initialized) RoUninitialize(); }
    } cleanup{ SUCCEEDED(apartment) };
    try {
        const UISettings settings;
        constexpr auto kinds = std::array{
            UIColorType::Accent, UIColorType::AccentLight1, UIColorType::AccentLight2,
            UIColorType::AccentLight3, UIColorType::AccentDark1, UIColorType::AccentDark2,
            UIColorType::AccentDark3
        };
        for (size_t index = 0; index < kinds.size(); ++index) {
            const auto color = settings.GetColorValue(kinds[index]);
            result[index] = (UINT32{color.R} << 16) | (UINT32{color.G} << 8) | color.B;
        }
        return true;
    } catch (...) {
        return false;
    }
}
