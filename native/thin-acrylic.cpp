#define NOMINMAX
// Desktop blur and AcrylicBrush color layers composed together in Windows Composition.
#include <windows.h>
#include <roapi.h>
#include <dwmapi.h>
#include <dispatcherqueue.h>
#include <windows.ui.composition.interop.h>
#include <windows.graphics.effects.interop.h>
#include <initguid.h>
#include <d2d1_1.h>
#include <d2d1effects.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.System.h>
#include <winrt/Windows.Graphics.Effects.h>
#include <winrt/Windows.UI.Composition.Desktop.h>
#include <algorithm>
#include <unordered_map>
#include <vector>

namespace F = winrt::Windows::Foundation;
namespace G = winrt::Windows::Graphics::Effects;
namespace WUC = winrt::Windows::UI::Composition;
namespace Sys = winrt::Windows::System;
namespace Abi = ABI::Windows::Graphics::Effects;

namespace {
using Source = G::IGraphicsEffectSource;
struct Effect : winrt::implements<Effect, G::IGraphicsEffect, Source, Abi::IGraphicsEffectD2D1Interop> {
    Effect(GUID const id, std::vector<F::IInspectable> props, std::vector<Source> src)
      : id(id), props(std::move(props)), sources(std::move(src)) {}
    winrt::hstring Name() const { return name; }
    void Name(winrt::hstring const& value) { name = value; }
    HRESULT __stdcall GetEffectId(GUID* value) noexcept override { if (!value) return E_POINTER; *value=id; return S_OK; }
    HRESULT __stdcall GetNamedPropertyMapping(LPCWSTR, UINT*, Abi::GRAPHICS_EFFECT_PROPERTY_MAPPING*) noexcept override { return E_NOTIMPL; }
    HRESULT __stdcall GetPropertyCount(UINT* value) noexcept override { if (!value) return E_POINTER; *value=static_cast<UINT>(props.size()); return S_OK; }
    HRESULT __stdcall GetSourceCount(UINT* value) noexcept override { if (!value) return E_POINTER; *value=static_cast<UINT>(sources.size()); return S_OK; }
    HRESULT __stdcall GetProperty(UINT index, ABI::Windows::Foundation::IPropertyValue** value) noexcept override {
        if (!value) return E_POINTER;
        *value = nullptr;
        if (index >= props.size()) return E_BOUNDS;
        try { winrt::copy_to_abi(props[index].as<F::IPropertyValue>(), *reinterpret_cast<void**>(value)); return S_OK; }
        catch (...) { return winrt::to_hresult(); }
    }
    HRESULT __stdcall GetSource(UINT index, Abi::IGraphicsEffectSource** value) noexcept override {
        if (!value) return E_POINTER;
        *value = nullptr;
        if (index >= sources.size()) return E_BOUNDS;
        winrt::copy_to_abi(sources[index], *reinterpret_cast<void**>(value));
        return S_OK;
    }
    GUID id;
    winrt::hstring name;
    std::vector<F::IInspectable> props;
    std::vector<Source> sources;
};
struct Connection {
    WUC::Desktop::DesktopWindowTarget target{nullptr};
    WUC::ContainerVisual root{nullptr}, region{nullptr};
    WUC::SpriteVisual background{nullptr}, regionVisual{nullptr};
    WUC::CompositionRoundedRectangleGeometry regionShape{nullptr};
    WUC::InsetClip regionClip{nullptr};
};
struct State {
    Sys::DispatcherQueueController queue{nullptr};
    WUC::Compositor compositor{nullptr};
    std::unordered_map<HWND,Connection> windows;
    std::unordered_map<uint64_t,WUC::CompositionEffectBrush> brushes;
    std::unordered_map<uint64_t,WUC::CompositionEffectBrush> acrylicBrushes;
};
State* state{}; // Electron owns this dispatcher until process termination.
State& get_state() {
    if (state) return *state;
    const HRESULT hr = RoInitialize(RO_INIT_SINGLETHREADED);
    if (FAILED(hr) && hr != RPC_E_CHANGED_MODE) winrt::check_hresult(hr);
    auto value=std::make_unique<State>();
    if (!Sys::DispatcherQueue::GetForCurrentThread()) {
        DispatcherQueueOptions options{ sizeof(DispatcherQueueOptions), DQTYPE_THREAD_CURRENT, DQTAT_COM_NONE };
        winrt::check_hresult(CreateDispatcherQueueController(options, reinterpret_cast<ABI::Windows::System::IDispatcherQueueController**>(winrt::put_abi(value->queue))));
    }
    value->compositor=WUC::Compositor();
    return *(state=value.release());
}
WUC::CompositionEffectBrush acrylic_backdrop(State& owner, uint32_t tint, uint32_t tintAlpha, uint32_t luminosityColor, uint32_t luminosity) {
    const uint64_t key=uint64_t{tint} | (uint64_t{tintAlpha}<<24) | (uint64_t{luminosityColor}<<32) | (uint64_t{luminosity}<<56);
    if (const auto found=owner.acrylicBrushes.find(key);found!=owner.acrylicBrushes.end()) return found->second;
    auto source=WUC::CompositionEffectSourceParameter(L"HostBackdrop");
    auto graph=winrt::make<Effect>(CLSID_D2D1GaussianBlur,
        std::vector<F::IInspectable>{F::PropertyValue::CreateSingle(30.f),F::PropertyValue::CreateUInt32(D2D1_GAUSSIANBLUR_OPTIMIZATION_BALANCED),F::PropertyValue::CreateUInt32(D2D1_BORDER_MODE_HARD)},
        std::vector<Source>{source});
    const auto blend=[](uint32_t mode, Source backdrop, uint32_t color, uint32_t alpha) {
        const float rgba[]{float((color>>16)&255)/255.f,float((color>>8)&255)/255.f,float(color&255)/255.f,float(alpha)/255.f};
        auto flood=winrt::make<Effect>(CLSID_D2D1Flood,std::vector<F::IInspectable>{F::PropertyValue::CreateSingleArray(rgba)},std::vector<Source>{});
        return winrt::make<Effect>(CLSID_D2D1Blend,std::vector<F::IInspectable>{F::PropertyValue::CreateUInt32(mode)},std::vector<Source>{backdrop,flood.as<Source>()});
    };
    // The renderer passes the exact two colors produced by AcrylicBrush.
    if (luminosity) graph=blend(D2D1_BLEND_MODE_LUMINOSITY,graph.as<Source>(),luminosityColor,luminosity);
    if (tintAlpha) graph=blend(D2D1_BLEND_MODE_COLOR,graph.as<Source>(),tint,tintAlpha);
    auto brush=owner.compositor.CreateEffectFactory(graph).CreateBrush();
    brush.SetSourceParameter(L"HostBackdrop",owner.compositor.CreateHostBackdropBrush());
    if (owner.acrylicBrushes.size() >= 32) owner.acrylicBrushes.clear();
    owner.acrylicBrushes.emplace(key,brush);
    return brush;
}
void toggle_host(HWND hwnd, BOOL enabled) {
    winrt::check_hresult(DwmSetWindowAttribute(hwnd,DWMWA_USE_HOSTBACKDROPBRUSH,&enabled,sizeof(enabled)));
}
bool valid_window(HWND hwnd) {
    DWORD pid{};
    return hwnd && GetWindowThreadProcessId(hwnd,&pid)==GetCurrentThreadId() && pid==GetCurrentProcessId();
}
Connection& connection(State& owner, HWND hwnd) {
    if (const auto found=owner.windows.find(hwnd);found!=owner.windows.end()) return found->second;
    Connection next;
    const MARGINS frame{-1,-1,-1,-1};
    winrt::check_hresult(DwmExtendFrameIntoClientArea(hwnd,&frame));
    toggle_host(hwnd,TRUE);
    auto interop=owner.compositor.as<ABI::Windows::UI::Composition::Desktop::ICompositorDesktopInterop>();
    winrt::check_hresult(interop->CreateDesktopWindowTarget(hwnd,FALSE,
        reinterpret_cast<ABI::Windows::UI::Composition::Desktop::IDesktopWindowTarget**>(winrt::put_abi(next.target))));
    next.root=owner.compositor.CreateContainerVisual();
    next.root.RelativeSizeAdjustment({1,1});
    next.target.Root(next.root);
    return owner.windows.emplace(hwnd,std::move(next)).first->second;
}
void release_if_empty(HWND hwnd) {
    if (!state) return;
    const auto found=state->windows.find(hwnd);
    if (found==state->windows.end() || found->second.region || found->second.background) return;
    try { found->second.target.Root(nullptr); } catch (...) {}
    state->windows.erase(found);
    if (IsWindow(hwnd)) {
        try { toggle_host(hwnd,FALSE); } catch (...) {}
        // Leave Electron's client frame extension alone; it also owns Mica.
    }
}
WUC::CompositionEffectBrush mica_region(State& owner, uint32_t tint, uint32_t opacity) {
    const uint64_t key=(uint64_t{1}<<63)|tint|(uint64_t{opacity}<<24);
    if (const auto found=owner.brushes.find(key);found!=owner.brushes.end()) return found->second;
    auto source=WUC::CompositionEffectSourceParameter(L"Wallpaper");
    const float rgba[]{float((tint>>16)&255)/255.f,float((tint>>8)&255)/255.f,float(tint&255)/255.f,float(opacity)/255.f};
    auto flood=winrt::make<Effect>(CLSID_D2D1Flood,std::vector<F::IInspectable>{F::PropertyValue::CreateSingleArray(rgba)},std::vector<Source>{});
    auto graph=winrt::make<Effect>(CLSID_D2D1Composite,std::vector<F::IInspectable>{F::PropertyValue::CreateUInt32(D2D1_COMPOSITE_MODE_SOURCE_OVER)},std::vector<Source>{source,flood.as<Source>()});
    auto brush=owner.compositor.CreateEffectFactory(graph).CreateBrush();
    auto wallpaper=owner.compositor.TryCreateBlurredWallpaperBackdropBrush();
    if (!wallpaper) throw winrt::hresult_error(E_NOTIMPL);
    brush.SetSourceParameter(L"Wallpaper",wallpaper);
    if (owner.brushes.size() >= 32) owner.brushes.clear();
    owner.brushes.emplace(key,brush);
    return brush;
}
}
extern "C" __declspec(dllexport) HRESULT __stdcall QuerySystemBackdropRegion(uint32_t mica) noexcept {
    try {
        auto& owner=get_state();
        if (mica && !owner.compositor.TryCreateBlurredWallpaperBackdropBrush()) return E_NOTIMPL;
        if (!mica) acrylic_backdrop(owner,0x202020,128,0x202020,245);
        return S_OK;
    } catch (...) { return winrt::to_hresult(); }
}
extern "C" __declspec(dllexport) HRESULT __stdcall SetWindowAcrylicBrush(HWND hwnd, uint32_t tint,
    uint32_t tintAlpha, uint32_t luminosityColor, uint32_t luminosity) noexcept {
    if (!valid_window(hwnd) || tint>0xffffff || luminosityColor>0xffffff || tintAlpha>255 || luminosity>255) return E_INVALIDARG;
    try {
        auto& owner=get_state();
        auto brush=acrylic_backdrop(owner,tint,tintAlpha,luminosityColor,luminosity);
        auto& c=connection(owner,hwnd);
        if (!c.background) {
            c.background=owner.compositor.CreateSpriteVisual();
            c.background.RelativeSizeAdjustment({1,1});
            c.root.Children().InsertAtBottom(c.background);
        }
        c.background.Brush(brush);
        return S_OK;
    } catch (...) { return winrt::to_hresult(); }
}
extern "C" __declspec(dllexport) void __stdcall ClearWindowAcrylicBrush(HWND hwnd) noexcept {
    if (!state) return;
    const auto found=state->windows.find(hwnd);
    if (found==state->windows.end()) return;
    auto& c=found->second;
    if (c.background) {
        try { c.root.Children().Remove(c.background); } catch (...) {}
        c.background=nullptr;
    }
    release_if_empty(hwnd);
}
extern "C" __declspec(dllexport) HRESULT __stdcall SetSystemBackdropRegion(HWND hwnd, uint32_t kind,
    int32_t x, int32_t y, uint32_t width, uint32_t height, uint32_t radius,
    uint32_t cropLeft, uint32_t cropTop, uint32_t cropRight, uint32_t cropBottom,
    uint32_t tint, uint32_t tintAlpha, uint32_t luminosityColor, uint32_t luminosity) noexcept {
    if (!valid_window(hwnd) || kind>2 || !width || !height || width>16384 || height>16384 || radius>1024 ||
        cropLeft>=width || cropRight>=width-cropLeft || cropTop>=height || cropBottom>=height-cropTop ||
        tint>0xffffff || luminosityColor>0xffffff || tintAlpha>255 || luminosity>255) return E_INVALIDARG;
    try {
        auto& owner=get_state();
        // Do not expose a hole if the system fails to provide the actual material.
        const WUC::CompositionBrush brush = kind==0 ? acrylic_backdrop(owner,tint,tintAlpha,luminosityColor,luminosity).as<WUC::CompositionBrush>()
            : mica_region(owner,tint,tintAlpha).as<WUC::CompositionBrush>();
        auto& c=connection(owner,hwnd);
        if (!c.region) {
            c.region=owner.compositor.CreateContainerVisual();
            c.regionVisual=owner.compositor.CreateSpriteVisual();
            c.regionShape=owner.compositor.CreateRoundedRectangleGeometry();
            c.regionVisual.Clip(owner.compositor.CreateGeometricClip(c.regionShape));
            c.regionClip=owner.compositor.CreateInsetClip();
            c.region.Clip(c.regionClip);
            c.region.Children().InsertAtTop(c.regionVisual);
            c.root.Children().InsertAtTop(c.region);
        }
        auto size=winrt::Windows::Foundation::Numerics::float2{float(width),float(height)};
        c.region.Offset({float(x),float(y),0});
        c.region.Size(size);
        c.regionVisual.Size(size);
        c.regionShape.Size(size);
        const float round=std::min(float(radius),std::min(size.x,size.y)*.5f);
        c.regionShape.CornerRadius({round,round});
        c.regionClip.LeftInset(float(cropLeft)); c.regionClip.TopInset(float(cropTop));
        c.regionClip.RightInset(float(cropRight)); c.regionClip.BottomInset(float(cropBottom));
        c.regionVisual.Brush(brush);
        return S_OK;
    } catch (...) { return winrt::to_hresult(); }
}
extern "C" __declspec(dllexport) void __stdcall ClearSystemBackdropRegion(HWND hwnd) noexcept {
    if (!state) return;
    const auto found=state->windows.find(hwnd);
    if (found==state->windows.end()) return;
    auto& c=found->second;
    if (c.region) {
        try { c.root.Children().Remove(c.region); } catch (...) {}
        c.region=nullptr; c.regionVisual=nullptr; c.regionShape=nullptr; c.regionClip=nullptr;
    }
    release_if_empty(hwnd);
}
