#include <windows.h>
#include <appmodel.h>
#include <roapi.h>
#include <winrt/Windows.Data.Xml.Dom.h>
#include <winrt/Windows.UI.Notifications.h>
#include <array>
#include <string>

extern "C" __declspec(dllexport) long __stdcall GetBadgeApplicationId(wchar_t* output, unsigned capacity) noexcept {
    return GetCurrentApplicationUserModelId(&capacity, output);
}

extern "C" __declspec(dllexport) HRESULT __stdcall SetNativeTaskbarBadge(unsigned count, unsigned glyph) noexcept {
    using namespace winrt::Windows::UI::Notifications;
    static constexpr std::array<const wchar_t*, 13> values{
        L"none", L"activity", L"alarm", L"alert", L"attention", L"available", L"away",
        L"busy", L"error", L"newMessage", L"paused", L"playing", L"unavailable"
    };
    // Glyph 0 denotes the numeric path. Count 0 clears both kinds of badge.
    if (glyph >= values.size() || (count != 0 && glyph != 0)) return E_INVALIDARG;
    wchar_t appId[130]{};
    const auto identity = GetBadgeApplicationId(appId, ARRAYSIZE(appId));
    if (identity != ERROR_SUCCESS) return HRESULT_FROM_WIN32(identity);
    const auto apartment = RoInitialize(RO_INIT_MULTITHREADED);
    if (FAILED(apartment) && apartment != RPC_E_CHANGED_MODE) return apartment;
    HRESULT result = S_OK;
    try {
        auto updater = BadgeUpdateManager::CreateBadgeUpdaterForApplication();
        if (!count && !glyph) {
            updater.Clear();
        } else {
            auto xml = BadgeUpdateManager::GetTemplateContent(glyph ? BadgeTemplateType::BadgeGlyph : BadgeTemplateType::BadgeNumber);
            auto badge = xml.DocumentElement();
            if (glyph) badge.SetAttribute(L"value", values[glyph]);
            else badge.SetAttribute(L"value", std::to_wstring(count));
            updater.Update(BadgeNotification(xml));
        }
    } catch (...) { result = winrt::to_hresult(); }
    if (SUCCEEDED(apartment)) RoUninitialize();
    return result;
}
