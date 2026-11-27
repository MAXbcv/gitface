export const colors = {
  bg: '#0b1220',
  surface: '#121b2e',
  surfaceAlt: '#18233a',
  border: '#24314d',
  text: '#e8eefc',
  textMuted: '#93a4c4',
  textFaint: '#64748b',
  primary: '#3b82f6',
  primaryDark: '#1d4ed8',
  primarySoft: 'rgba(59,130,246,0.14)',
  success: '#22c55e',
  successSoft: 'rgba(34,197,94,0.14)',
  warning: '#f59e0b',
  warningSoft: 'rgba(245,158,11,0.14)',
  danger: '#ef4444',
  dangerSoft: 'rgba(239,68,68,0.14)',
  info: '#38bdf8',
  infoSoft: 'rgba(56,189,248,0.14)',
  white: '#ffffff',
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
};

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 22,
  pill: 999,
};

export const typography = {
  title: { fontSize: 26, fontWeight: '800' as const, color: colors.text, letterSpacing: -0.4 },
  h2: { fontSize: 19, fontWeight: '700' as const, color: colors.text },
  body: { fontSize: 15, color: colors.text, lineHeight: 22 },
  small: { fontSize: 13, color: colors.textMuted },
  tiny: { fontSize: 11, color: colors.textFaint, letterSpacing: 0.4 },
};
