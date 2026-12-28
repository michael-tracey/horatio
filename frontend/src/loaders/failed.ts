/**
 * When the app's first scripts don't arrive (#1679), nothing of the app is there to say
 * so: index.html does it itself, on its loading screen, with the script below. The
 * browser says when a script failed, so one that is only slow is never taken for it.
 */

/** Where to ask for the site's index.html afresh, past what the browser and the service worker keep: they know it by its bare address. */
export const FRESH_INDEX = "/index.html?fresh=";
/** How long to wait for it before taking the connection to be down. */
export const FRESH_INDEX_MS = 10_000;

/** The app's own scripts the page has asked for: the first one and, as Vite lists them, the files each needs. */
export const ASKED_FOR = 'script[type="module"][src*="/assets/"],link[rel="modulepreload"][href*="/assets/"]';

export const TRYING_AGAIN = "Trying again…";
/** What couldn't load, and what to do; `still` after trying again. */
export const couldntLoad = (what: string, still = false) => `${what} ${still ? "still " : ""}couldn't load. Check your connection, then try again.`;

/**
 * The script index.html runs in its head, ahead of the app's own script: if that, or any
 * file it needs, fails to load, the loading screen says so and offers to try again
 * (splash.tsx's SplashFailed). Try again reloads only once the site answers, so with no
 * connection the page stays, rather than give way to the browser's own error page. It
 * asks for the scripts first, those kept by the browser costing nothing: Safari remembers
 * that one failed, and a reload alone never asks for it again. One that is gone (a 404)
 * is an update's, which the reload puts right. Nothing reloads by itself.
 */
export function sayIfScriptsFail(): string {
  return `(function(){
var failed=false;
function say(){
var s=document.querySelector("#root>.splash");if(!s)return;
var box=s.querySelector(".splash-failed"),text=box.querySelector("p"),button=box.querySelector("button"),trying=false;
s.removeAttribute("role");s.removeAttribute("aria-label");s.setAttribute("data-failed","");box.hidden=false;
button.addEventListener("click",function(){
if(trying)return;trying=true;text.textContent=${JSON.stringify(TRYING_AGAIN)};
var stop=new AbortController(),timer=setTimeout(function(){stop.abort()},${FRESH_INDEX_MS});
fetch(${JSON.stringify(FRESH_INDEX)}+Date.now(),{cache:"no-store",signal:stop.signal}).then(function(r){clearTimeout(timer);if(!r.ok)throw r.status;
return Promise.all([].map.call(document.querySelectorAll(${JSON.stringify(ASKED_FOR)}),function(f){return fetch(f.src||f.href).then(function(r){return r.blob()})}))
}).then(function(){location.reload()}).catch(function(){clearTimeout(timer);trying=false;text.textContent=${JSON.stringify(couldntLoad("Horatio", true))}})})}
window.addEventListener("error",function(e){
var t=e.target;if(failed||!t||t.tagName!=="SCRIPT"||t.type!=="module")return;
failed=true;if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",say);else say()},true)})();`;
}
