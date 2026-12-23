import "./sportsbook.css";
import { useEffect, useState } from "react";
import DataTable from "../../common/DataTable.jsx";
import { api } from "./api.js";

// The server sends at most this many alerts at a time (the newest).
const MAX_ALERTS = 500;

export default function Alert() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .getAlerts({ page: 1, pageSize: MAX_ALERTS })
      .then((payload) => setData({ rows: payload.rows ?? [], total: payload.total ?? 0 }))
      .catch((e) => setError(e.message));
  }, []);

  const rows = (data?.rows ?? []).map((r) => ({ ...r, text: JSON.stringify(r.alert_data, null, 2) }));
  return (
    <section>
      <h2>Alerts</h2>
      {error && <p>Could not load: {error}</p>}
      {data && data.total > data.rows.length && (
        <p className="muted">
          There are {data.total.toLocaleString("en-US")} alerts; the newest {data.rows.length} are listed.
        </p>
      )}
      <DataTable
        rows={rows}
        rowKey={(r) => r.id}
        noun="alerts"
        empty={data ? "No alerts yet." : "Loading…"}
        initialSort={{ key: "timestamp", dir: -1 }}
        columns={[
          {
            key: "timestamp",
            label: "Timestamp",
            value: (r) => new Date(r.timestamp).getTime(),
            text: (r) => new Date(r.timestamp).toLocaleString("en-US")
          },
          { key: "text", label: "Alert data", sort: false, render: (r) => <pre>{r.text}</pre> }
        ]}
      />
    </section>
  );
}
