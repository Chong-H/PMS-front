import type { GlobalThemeOverrides } from 'naive-ui'

// Naive UI derives secondary button colors from these values, so it needs literal colors here.
const actionColor = '#9ee86f'
const actionInk = '#173300'
const actionHover = '#abf080'
const actionPressed = '#88d65b'
const surface = '#1f211e'
const textColor = '#f3f5f0'
const mutedText = '#d0d0ce'

const sharedThemeOverrides = {
  common: {
    fontFamily: 'var(--pms-font)',
    fontSize: '14px',
    borderRadius: '13px',
    heightSmall: '36px',
    heightMedium: '44px',
    heightLarge: '48px',
  },
  Card: {
    borderRadius: '24px',
  },
  Dialog: {
    borderRadius: '24px',
  },
  Button: {
    borderRadiusSmall: '999px',
    borderRadiusMedium: '999px',
    borderRadiusLarge: '999px',
    fontWeight: '600',
    colorPrimary: actionColor,
    colorHoverPrimary: actionHover,
    colorPressedPrimary: actionPressed,
    colorFocusPrimary: actionColor,
    colorDisabledPrimary: actionColor,
    borderPrimary: '1px solid transparent',
    borderHoverPrimary: '1px solid transparent',
    borderPressedPrimary: '1px solid transparent',
    borderFocusPrimary: '1px solid var(--pms-focus)',
    borderDisabledPrimary: '1px solid transparent',
    textColorPrimary: actionInk,
    textColorHoverPrimary: actionInk,
    textColorPressedPrimary: actionInk,
    textColorFocusPrimary: actionInk,
    textColorDisabledPrimary: actionInk,
  },
} satisfies GlobalThemeOverrides

export const blackGreenThemeOverrides: GlobalThemeOverrides = {
  ...sharedThemeOverrides,
  common: {
    ...sharedThemeOverrides.common,
    primaryColor: actionColor,
    primaryColorHover: actionHover,
    primaryColorPressed: actionPressed,
    primaryColorSuppl: actionHover,
    successColor: actionColor,
    successColorHover: actionHover,
    successColorPressed: actionPressed,
    successColorSuppl: actionHover,
    infoColor: '#b4d2a8',
    textColor1: textColor,
    textColor2: '#e9ebe6',
    textColor3: mutedText,
    placeholderColor: '#aeb3ab',
    bodyColor: '#131512',
    cardColor: surface,
    modalColor: surface,
    popoverColor: '#252724',
    inputColor: '#2a2c29',
    inputColorDisabled: '#242623',
    actionColor: '#2a2c29',
    buttonColor2: '#2a2c29',
    buttonColor2Hover: '#353734',
    buttonColor2Pressed: '#3d403c',
    borderColor: '#424441',
    dividerColor: '#30332f',
  },
  Alert: {
    colorWarning: surface,
    titleTextColorWarning: textColor,
    contentTextColorWarning: mutedText,
    iconColorWarning: '#e3bc74',
  },
}

const lightSurface = '#ffffff'
const lightText = '#0e0e0c'
const lightMuted = '#454744'
const lightSubtle = '#f1f0ec'
const lightAccentHover = '#315315'
const lightAccentPressed = '#102800'

export const lightGreenThemeOverrides: GlobalThemeOverrides = {
  ...sharedThemeOverrides,
  common: {
    ...sharedThemeOverrides.common,
    primaryColor: actionInk,
    primaryColorHover: lightAccentHover,
    primaryColorPressed: lightAccentPressed,
    primaryColorSuppl: lightAccentHover,
    successColor: actionInk,
    successColorHover: lightAccentHover,
    successColorPressed: lightAccentPressed,
    successColorSuppl: lightAccentHover,
    infoColor: lightAccentHover,
    infoColorHover: lightAccentHover,
    infoColorPressed: actionInk,
    infoColorSuppl: lightAccentHover,
    textColor1: lightText,
    textColor2: '#2e302b',
    textColor3: lightMuted,
    placeholderColor: '#65675f',
    bodyColor: '#fbfbf9',
    cardColor: lightSurface,
    modalColor: lightSurface,
    popoverColor: lightSurface,
    inputColor: lightSurface,
    inputColorDisabled: lightSubtle,
    actionColor: lightSubtle,
    buttonColor2: lightSubtle,
    buttonColor2Hover: '#e7e6e1',
    buttonColor2Pressed: '#ddddd6',
    borderColor: '#c5c8bf',
    dividerColor: '#e3e3e1',
  },
  Alert: {
    colorWarning: lightSubtle,
    titleTextColorWarning: lightText,
    contentTextColorWarning: lightMuted,
    iconColorWarning: '#735a2b',
  },
}
