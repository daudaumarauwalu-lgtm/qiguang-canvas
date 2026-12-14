/** Build-time bridge only. Browser and assistant execute the same pure scene rules. */
export { validateDocument, validateElement, createElement, applyCommands } from "./commands";
export { createBlankTemplate } from "./templates";
export { exportSvg } from "./export-svg";
export { paperBounds } from "./paper";
export { validateVectorPaths } from "./vector";
export { ASSETS, CATEGORIES } from "../assets/catalog";
