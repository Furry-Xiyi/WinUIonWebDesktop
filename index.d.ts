export interface GalleryNotificationFeatures {
  HeroImage: boolean
  Sound: boolean
  Progress: boolean
  Controls: boolean
  Actions?: boolean
  TextInput?: boolean
  SelectionInput?: boolean
  ContextMenu?: boolean
  IndeterminateProgress?: boolean
  MaxActions?: number
}

export interface GalleryNotificationSurvey {
  Rating: number
  Comment: string
}

export interface GalleryNotificationAction {
  Id: string
  Text: string
  InputId?: string
  Placement?: 'Button' | 'ContextMenu'
  Style?: 'Default' | 'Success' | 'Critical'
  Icon?: string
}

export type GalleryNotificationInput =
  { Id: string; Type: 'Text'; Title?: string; Placeholder?: string; DefaultValue?: string } |
  { Id: string; Type: 'Selection'; Title?: string; Items: { Id: string; Text: string }[]; DefaultValue?: string }

export interface GalleryNotificationActionResult {
  ActionId: string
  Inputs: Record<string,string>
  Tag?: string
}

export interface GalleryDesktopNotification {
  Title: string
  Body?: string
  Icon?: string
  Image?: string
  Tag?: string
  LaunchUrl?: string
  Sound?: 'Default' | 'IM' | 'Reminder' | 'SMS' | 'Alarm' | 'Call'
  CircularLogo?: boolean
  Attribution?: string
  Survey?: { Placeholder: string; Submit: string; Ratings: string[] }
  Progress?: { Title: string; Status: string; Value: number | 'Indeterminate'; ValueText?: string }
  Actions?: GalleryNotificationAction[]
  Inputs?: GalleryNotificationInput[]
}
export interface GalleryDesktopBridge {
  Platform: 'win32' | 'darwin' | 'linux'
  GetCapabilities(): Promise<{ Notifications: boolean; NotificationFeatures: GalleryNotificationFeatures; Badges: boolean; BadgeDot: boolean; BadgeGlyphs: boolean; JumpList: boolean; JumpListKind?: "WindowsJumpList" | "MacDockMenu" }>
  GetAppWindowModes?(): Promise<import('winuionweb/windowing').AppWindowSampleMode[]>
  SupportsClipboardMonitor?(): Promise<boolean>
  SetClipboardMonitorEnabled?(enabled:boolean): Promise<boolean>
  SubscribeClipboardMonitor?(callback:()=>void): ()=>void
  SupportsClipboardOptions?(): Promise<boolean>
  CopyClipboardTextWithOptions?(text: string, history: boolean, roaming: boolean): Promise<boolean>
  SupportsClipboardFiles?(): Promise<boolean>
  CopySelectedFiles?(): Promise<string[] | null>
  ReadClipboardFileNames?(): Promise<string[] | null>
  ShowAppWindow?(options: import('winuionweb/windowing').AppWindowSampleOptions): Promise<boolean>
  SubscribeAppWindowClosed?(listener: Parameters<NonNullable<import('winuionweb/windowing').AppWindowSampleHost['SubscribeAppWindowClosed']>>[0]): () => void
  UpdateAppWindows?(options: import('winuionweb/windowing').AppWindowSampleOptions): Promise<boolean>
  SetTitleBarTheme(dark: boolean): Promise<boolean>
  ShowNotification(options: GalleryDesktopNotification): Promise<boolean>
  TakeNotificationSurvey(): Promise<GalleryNotificationSurvey | null>
  SubscribeNotificationSurvey(listener: () => void): () => void
  TakeNotificationAction(): Promise<GalleryNotificationActionResult | null>
  SubscribeNotificationAction(listener: () => void): () => void
  SetBadge(count?: number): Promise<boolean>
  ClearBadge(): Promise<boolean>
  SetBadgeGlyph(glyph: string): Promise<boolean>
  SetJumpList(items: { Title: string; Description?: string; Route: string }[]): Promise<boolean>
}
declare global { interface Window { winUIOnWebDesktop?: GalleryDesktopBridge } }
