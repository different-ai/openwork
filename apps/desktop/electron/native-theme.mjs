/** Gray is drawn on the light base, so the system only ever sees light, dark or system. */
export function nativeThemeSource(mode) {
  return mode === "gray" ? "light" : mode;
}

/**
 * Windows paints its own strip behind the caption buttons. In gray it is
 * transparent so the page shows through; every other theme uses the system colors.
 * @param {(name: "3d-face" | "button-text") => string} systemColor
 */
export function windowsTitleBarOverlay(mode, systemColor) {
  return mode === "gray"
    ? { color: "#00000000", symbolColor: "#202124" }
    : { color: systemColor("3d-face"), symbolColor: systemColor("button-text") };
}
