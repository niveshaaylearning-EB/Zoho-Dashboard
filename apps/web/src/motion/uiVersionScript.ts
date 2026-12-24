// Shared by the root layout (server) and uiVersion.ts (browser): where the choice is saved, and the
// one-line script that applies it before the first paint.
export const UI_VERSION_KEY = "ui-version";
export const uiVersionScript = `try{if(localStorage.getItem("${UI_VERSION_KEY}")==="new")document.documentElement.setAttribute("data-ui","new")}catch(e){}`;
