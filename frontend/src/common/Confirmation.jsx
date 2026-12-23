import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import './confirmation.css';

const Confirmation = createContext(null);
export const useConfirmation = () => useContext(Confirmation);

const icons = {
  send: <path d="m21 3-7 18-3.5-7.5L3 10l18-7Zm0 0L10.5 13.5" />,
  logout: <path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m6-13 5 5-5 5M9 12h12" />,
  delete: <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7" />,
};

// One modal in the browser's top layer, including when a settings or details
// dialog is already open. Only the explicit action button resolves to true.
export function ConfirmationProvider({ children }) {
  const dialog = useRef(null);
  const pending = useRef(null);
  const [request, setRequest] = useState(null);
  const ask = useCallback(options => new Promise(resolve => {
    if (pending.current) return resolve(false);
    pending.current = resolve;
    setRequest(options);
  }), []);

  const finish = accepted => {
    const resolve = pending.current;
    if (!resolve) return;
    pending.current = null;
    dialog.current.close();
    setRequest(null);
    resolve(accepted);
  };

  useLayoutEffect(() => {
    if (request) dialog.current.showModal();
  }, [request]);
  useLayoutEffect(() => () => {
    pending.current?.(false);
    pending.current = null;
  }, []);

  return <Confirmation.Provider value={ask}>
    {children}
    {request && <dialog ref={dialog} className="action-dialog" role="alertdialog"
      aria-labelledby="action-title" aria-describedby="action-description"
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
      onCancel={event => { event.preventDefault(); finish(false); }}
      onClick={event => { if (event.target === event.currentTarget) finish(false); }}>
      <div className="action-body">
        <div className="action-heading">
          <span className={'action-icon ' + request.icon} aria-hidden="true">
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{icons[request.icon]}</svg>
          </span>
          <h2 id="action-title">{request.title}</h2>
        </div>
        <p id="action-description">{request.message}</p>
        <div className="action-buttons">
          <button type="button" onClick={() => finish(false)}>Cancel</button>
          <button type="button" className={request.icon === 'delete' ? 'danger' : 'primary'}
            onClick={() => finish(true)}>{request.action}</button>
        </div>
      </div>
    </dialog>}
  </Confirmation.Provider>;
}
