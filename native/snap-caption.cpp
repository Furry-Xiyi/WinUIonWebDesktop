// Windows-only Snap hover for the Gallery's Web-rendered caption button.
#define WIN32_LEAN_AND_MEAN
#include <Windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <dwmapi.h>

constexpr UINT_PTR kSubclass = 0x57A9;
constexpr UINT kClick = WM_APP + 0x379;
constexpr UINT kState = WM_APP + 0x37a;
struct State { int Right, Top, Width, Height; ULONGLONG PressedAt; int Pointer; };

static bool Hit(HWND hwnd, const State& state, LPARAM param) noexcept {
  if (state.Width <= 0 || state.Height <= 0) return false;
  POINT point{ GET_X_LPARAM(param), GET_Y_LPARAM(param) };
  RECT client{};
  if (!ScreenToClient(hwnd, &point) || !GetClientRect(hwnd, &client)) return false;
  const LONG right = client.right - state.Right;
  const RECT button{right - state.Width, state.Top, right, state.Top + state.Height};
  return PtInRect(&button, point);
}
static void Pointer(HWND hwnd, State& state, int value) noexcept {
  if (state.Pointer == value) return;
  state.Pointer = value;
  PostMessageW(hwnd, kState, value, 0);
}
static LRESULT CALLBACK ParentProc(HWND hwnd, UINT msg, WPARAM w, LPARAM l, UINT_PTR id, DWORD_PTR ref) {
  auto& state = *reinterpret_cast<State*>(ref);
  switch (msg) {
    case WM_NCHITTEST:
      if (Hit(hwnd, state, l)) return HTMAXBUTTON;
      break;
    case WM_NCMOUSEMOVE:
      if (w == HTMAXBUTTON && Hit(hwnd, state, l)) {
        TRACKMOUSEEVENT tracking{sizeof(tracking), TME_LEAVE | TME_NONCLIENT, hwnd, 0};
        TrackMouseEvent(&tracking);
        Pointer(hwnd, state, state.PressedAt ? 2 : 1);
        LRESULT result{};
        if (DwmDefWindowProc(hwnd, msg, w, l, &result)) return result;
        return DefWindowProcW(hwnd, msg, w, l);
      }
      break;
    case WM_NCLBUTTONDOWN:
      if (w == HTMAXBUTTON && Hit(hwnd, state, l)) {
        state.PressedAt = GetTickCount64();
        Pointer(hwnd, state, 2);
        return 0;
      }
      break;
    case WM_NCLBUTTONUP: {
      if (!state.PressedAt) break;
      const bool inside = w == HTMAXBUTTON && Hit(hwnd, state, l);
      const bool click = inside && GetTickCount64() - state.PressedAt <= 1500;
      state.PressedAt = 0;
      Pointer(hwnd, state, inside ? 1 : 0);
      if (click) PostMessageW(hwnd, kClick, 0, 0);
      return 0;
    }
    case WM_CANCELMODE:
    case WM_NCMOUSELEAVE:
    case WM_CAPTURECHANGED:
      state.PressedAt = 0;
      Pointer(hwnd, state, 0);
      break;
    case WM_NCDESTROY:
      RemoveWindowSubclass(hwnd, ParentProc, id);
      HeapFree(GetProcessHeap(), 0, &state);
      break;
  }
  return DefSubclassProc(hwnd, msg, w, l);
}
static LRESULT CALLBACK ChildProc(HWND child, UINT msg, WPARAM w, LPARAM l, UINT_PTR id, DWORD_PTR ref) {
  if (msg == WM_NCDESTROY) RemoveWindowSubclass(child, ChildProc, id);
  if (msg == WM_NCHITTEST) {
    const auto root = reinterpret_cast<HWND>(ref);
    DWORD_PTR state{};
    if (GetWindowSubclass(root, ParentProc, kSubclass, &state) &&
        Hit(root, *reinterpret_cast<State*>(state), l)) return HTTRANSPARENT;
  }
  return DefSubclassProc(child, msg, w, l);
}
static BOOL CALLBACK InstallChild(HWND child, LPARAM parent) {
  if (GetWindowThreadProcessId(child, nullptr) == GetCurrentThreadId()) {
    SetWindowSubclass(child, ChildProc, kSubclass, static_cast<DWORD_PTR>(parent));
  }
  return TRUE;
}
extern "C" __declspec(dllexport) BOOL WINAPI SetSnapRect(HWND hwnd, int right, int top, int width, int height) {
  if (GetWindowThreadProcessId(hwnd, nullptr) != GetCurrentThreadId()) return FALSE;
  if (right < 0 || top < 0 || width < 0 || height < 0 ||
      right > 512 || top > 256 || width > 512 || height > 512) return FALSE;
  DWORD_PTR existing{};
  if (!GetWindowSubclass(hwnd, ParentProc, kSubclass, &existing)) {
    if (!width || !height) return TRUE;
    auto* state = static_cast<State*>(HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof(State)));
    if (!state) return FALSE;
    if (!SetWindowSubclass(hwnd, ParentProc, kSubclass, reinterpret_cast<DWORD_PTR>(state))) {
      HeapFree(GetProcessHeap(), 0, state);
      return FALSE;
    }
    existing = reinterpret_cast<DWORD_PTR>(state);
  }
  auto& state = *reinterpret_cast<State*>(existing);
  state.Right = right;
  state.Top = top;
  state.Width = width;
  state.Height = height;
  if (!width || !height) { state.PressedAt = 0; Pointer(hwnd, state, 0); }
  else EnumChildWindows(hwnd, InstallChild, reinterpret_cast<LPARAM>(hwnd));
  return TRUE;
}
