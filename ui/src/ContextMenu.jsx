import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useS, closeMenu } from './store.js';

/* One editor right-click menu for the whole app. Items: {label, onClick, shortcut, disabled, danger, sub:[items]} or {sep:true}. */
function Item({ it, onDone }) {
  const [open, setOpen] = useState(false);
  const subRef = useRef(null);
  const [subStyle, setSubStyle] = useState({});
  // keep a submenu on screen: slide it up if it would run off the bottom, flip it to the left if it would run off the right
  useLayoutEffect(() => {
    if (!open || !subRef.current) return;
    const r = subRef.current.getBoundingClientRect(); const st = {};
    if (r.bottom > window.innerHeight - 6) st.top = -5 - (r.bottom - window.innerHeight + 6);
    if (r.right > window.innerWidth - 6) { st.left = 'auto'; st.right = '100%'; }
    setSubStyle(st);
  }, [open]);
  if (it.sep) return <div className="cm-sep" />;
  const go = () => { if (it.disabled || it.sub) return; onDone(); it.onClick && it.onClick(); };
  return (
    <div className={`cm-item${it.disabled ? ' off' : ''}${it.danger ? ' danger' : ''}`} onMouseEnter={() => it.sub && setOpen(true)} onMouseLeave={() => setOpen(false)}
      onClick={go} role="menuitem" aria-disabled={!!it.disabled}>
      <span className="cm-l">{it.checked !== undefined && <i className="cm-ck">{it.checked ? '✓' : ''}</i>}{it.label}</span>
      {it.shortcut && <span className="cm-k">{it.shortcut}</span>}
      {it.sub && <span className="cm-k">▸</span>}
      {it.sub && open && <div className="cm sub" ref={subRef} style={subStyle}>{it.sub.map((s, i) => <Item key={i} it={s} onDone={onDone} />)}</div>}
    </div>
  );
}

export default function ContextMenu() {
  const menu = useS((s) => s.menu);
  const ref = useRef(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.max(4, Math.min(menu.x, window.innerWidth - r.width - 4)), y: Math.max(4, Math.min(menu.y, window.innerHeight - r.height - 4)) });
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const away = (e) => { if (!ref.current || !ref.current.contains(e.target)) closeMenu(); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } };
    window.addEventListener('pointerdown', away, true); window.addEventListener('keydown', key, true);
    window.addEventListener('blur', closeMenu); window.addEventListener('wheel', closeMenu, { passive: true });
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', key, true); window.removeEventListener('blur', closeMenu); window.removeEventListener('wheel', closeMenu); };
  }, [menu]);
  if (!menu) return null;
  return (
    <div className="cm" ref={ref} style={{ left: pos.x, top: pos.y }} role="menu" onContextMenu={(e) => e.preventDefault()}>
      {menu.items.map((it, i) => <Item key={i} it={it} onDone={closeMenu} />)}
    </div>
  );
}
