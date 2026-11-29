export type ThemeMode = 'light' | 'dark';
export type ThemePreference = ThemeMode | 'system';

export const themeColors = {
  light: {
    background: '#F5F7F6',
    surface: '#FFFFFF',
    elevatedSurface: '#FFFFFF',
    navigation: '#FFFFFF',
    pressed: '#E8EFEB',
    primary: '#16A078',
    primarySoft: '#DDF5EC',
    text: '#17211E',
    muted: '#66736D',
    line: '#DCE5E0',
    danger: '#E45C62',
    warning: '#B97913',
    success: '#16845F',
    overlay: '#00000066',
  },
  dark: {
    background: '#101312',
    surface: '#1A211E',
    elevatedSurface: '#222B27',
    navigation: '#151B18',
    pressed: '#28332E',
    primary: '#45C99E',
    primarySoft: '#183C31',
    text: '#F4F7F5',
    muted: '#A2AEA8',
    line: '#34413A',
    danger: '#F2787C',
    warning: '#F2B84A',
    success: '#55D6A4',
    overlay: '#000000A6',
  },
} as const;

export function resolveThemeMode(preference: ThemePreference, systemMode: ThemeMode): ThemeMode {
  return preference === 'system' ? systemMode : preference;
}

export const spacing = {
  none: 0,
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 40,
} as const;

export const radii = {
  control: 14,
  card: 22,
  modal: 28,
  pill: 999,
} as const;

export const typography = {
  caption: { fontSize: 12, lineHeight: 16 },
  footnote: { fontSize: 14, lineHeight: 20 },
  body: { fontSize: 16, lineHeight: 24 },
  title: { fontSize: 22, lineHeight: 28 },
  largeTitle: { fontSize: 32, lineHeight: 38 },
} as const;

export const motion = {
  quick: 160,
  standard: 240,
  emphasis: 360,
} as const;

export const minimumTouchTarget = 44;

export const colors = {
  background: '#090A0D',
  surface: '#15171C',
  pressed: '#23262C',
  navigation: '#111318',
  coral: '#FF8578',
  teal: '#75E2CA',
  text: '#F5F6F8',
  muted: '#A0A5AF',
  line: '#292C32',
  red: '#FF625C',
  categoryFood: '#321B1A',
  categoryBills: '#211E32',
} as const;

export const categories = [
  { id: 'food', name: 'Food', emoji: '🍔', color: colors.categoryFood },
  { id: 'transport', name: 'Transport', emoji: '🚕', color: '#18242A' },
  { id: 'shopping', name: 'Shopping', emoji: '🛍️', color: '#2B1B2A' },
  { id: 'bills', name: 'Bills', emoji: '🧾', color: colors.categoryBills },
  { id: 'entertainment', name: 'Entertainment', emoji: '🎬', color: '#2A2117' },
  { id: 'health', name: 'Health', emoji: '💊', color: '#17271F' },
  { id: 'personal', name: 'Personal', emoji: '👤', color: '#20222A' },
  { id: 'other', name: 'Other', emoji: '📦', color: '#202124' },
] as const;

export type Category = (typeof categories)[number];

