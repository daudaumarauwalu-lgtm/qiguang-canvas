// The portrait toolbar reserves the actual chat entry width plus a gap.
// Both components consume this geometry without sharing their UI state.
export const CANVAS_DOCK_INSET = 12;
export const CANVAS_CHAT_ENTRY_SIZE = 48;
export const CANVAS_CHAT_ENTRY_GAP = 8;
// The phone dock ends before the chat entry starts.
export const CANVAS_CHAT_ENTRY_RESERVE = CANVAS_CHAT_ENTRY_SIZE + CANVAS_CHAT_ENTRY_GAP;
