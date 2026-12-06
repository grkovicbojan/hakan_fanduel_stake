import { useEffect, useState } from "react";
import { NavLink, Route, Routes } from "react-router-dom";
import Dashboard from "./pages/Dashboard.jsx";
import Settings from "./pages/Settings.jsx";
import Alert from "./pages/Alert.jsx";
import Extension from "./pages/Extension.jsx";
import Tipico from "./pages/Tipico.jsx";

// Who is logged in on sport.weienwong.online, and which pages they may open (the server enforces it too).
function useMe() {
  const [me, setMe] = useState(null);
  useEffect(() => {
    fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then(setMe).catch(() => {});
  }, []);
  return me;
}

export default function App() {
  const me = useMe();
  const may = (page) => !me || me.isAdmin || me.pages.includes(page);
  return (
    <div className="layout">
      <header>
        <div className="brand">
          <span className="brand-mark" aria-hidden>FD</span>
          <div>
            <h1>Fanduel Comparing</h1>
            {may("betburger") && <a className="brand-sub" href="/">← BetBurger tool</a>}
          </div>
        </div>
        <nav>
          <NavLink to="/" end>Sportsbook</NavLink>
          {may("fanduel-tipico") && <NavLink to="/tipico">Tipico</NavLink>}
          {(!me || me.isAdmin) && <NavLink to="/settings">Settings</NavLink>}
          <NavLink to="/alert">Alert</NavLink>
          {(!me || me.isAdmin) && <NavLink to="/extension">Extension</NavLink>}
        </nav>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/tipico" element={may("fanduel-tipico") ? <Tipico /> : <p className="muted">Your account may not open this page.</p>} />
          <Route path="/settings" element={!me || me.isAdmin ? <Settings /> : <p className="muted">Only the admin can change Settings.</p>} />
          <Route path="/alert" element={<Alert />} />
          <Route path="/extension" element={!me || me.isAdmin ? <Extension /> : <p className="muted">Only the admin can download extensions.</p>} />
        </Routes>
      </main>
    </div>
  );
}
