import { useEffect, useRef } from 'react';

// Shared focus behaviour, independent of authentication and persistence.
// Hidden/disabled controls (including collapsed native details) must not
// become keyboard stops. A closed mobile drawer is not a return target.
const selector = 'a[href], button, input:not([type="hidden"]), textarea, select, summary, [tabindex], [contenteditable="true"]';
function available(el) {
  if (!(el instanceof HTMLElement) || !el.isConnected ||
      el.closest('[hidden], [inert], [aria-hidden="true"]') || el.matches(':disabled')) return false;
  for (let node=el; node; node=node.parentElement) {
    const style=window.getComputedStyle(node);
    if (style.display==='none' || style.visibility==='hidden' || style.visibility==='collapse') return false;
    if (node!==el && node.matches('details:not([open])') &&
        !node.querySelector(':scope > summary')?.contains(el)) return false;
  }
  return true;
}
function visibleReturn(el) {
  if (!available(el) || el===document.body || el===document.documentElement) return false;
  const bounds=el.getBoundingClientRect();
  // jsdom has no layout; an actual off-canvas drawer has nonzero width.
  return !bounds.width || (bounds.right>0 && bounds.left<window.innerWidth);
}
function activeDialog() {
  return [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].filter(available).at(-1);
}
export default function useDialogFocus({ enabled=true, onEscape, returnSelector } = {}) {
  const ref=useRef(null);
  const opener=useRef(null);
  const callbacks=useRef({onEscape,returnSelector});
  callbacks.current={onEscape,returnSelector};
  useEffect(()=>{
    const panel=ref.current;
    if (!enabled || !panel) return undefined;
    const before=document.activeElement;
    if (!panel.contains(before) && before!==document.body) opener.current=before;
    const previous=opener.current;
    const fallback=callbacks.current.returnSelector;
    const active=()=>activeDialog()===panel;
    const focusPanel=()=>panel.focus({preventScroll:true});
    const items=()=>[...panel.querySelectorAll(selector)].filter(el=>
      available(el) && !el.matches('[tabindex^="-"]') &&
      (el.tabIndex>=0 || el.matches('summary, [contenteditable="true"]')));
    focusPanel();
    const contain=event=>{
      if(active() && !panel.contains(event.target)) focusPanel();
    };
    const keydown=event=>{
      if(!active() || event.defaultPrevented) return;
      if(event.key==='Escape'){
        event.preventDefault();
        event.stopPropagation();
        callbacks.current.onEscape?.();
        return;
      }
      if(event.key!=='Tab') return;
      const list=items(),current=document.activeElement;
      if(!list.length){event.preventDefault();focusPanel();return;}
      if(!list.includes(current) || (event.shiftKey ? current===list[0] : current===list.at(-1))){
        event.preventDefault();
        (event.shiftKey?list.at(-1):list[0]).focus();
      }
    };
    document.addEventListener('focusin',contain);
    document.addEventListener('keydown',keydown);
    return ()=>{
      document.removeEventListener('focusin',contain);
      document.removeEventListener('keydown',keydown);
      // React StrictMode replays effects while the same panel remains mounted.
      // Defer return until the committed DOM is known; never return to a hidden
      // owner workspace, a different modal, or steal a newer explicit focus.
      queueMicrotask(()=>{
        if(available(panel) || activeDialog()) return;
        const current=document.activeElement;
        if(current!==document.body && visibleReturn(current)) return;
        const target=visibleReturn(previous)?previous:
          fallback?[...document.querySelectorAll(fallback)].find(visibleReturn):null;
        target?.focus({preventScroll:true});
      });
    };
  },[enabled]);
  // A mode change or settled operation can remove the currently focused
  // input/button without firing focusin. Keep the same panel as a safe stop.
  useEffect(()=>{
    const panel=ref.current;
    if(enabled && panel && activeDialog()===panel &&
       !panel.contains(document.activeElement)) panel.focus({preventScroll:true});
  });
  return ref;
}
