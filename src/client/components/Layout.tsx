import type { PropsWithChildren } from "react";

interface LayoutProps {
  activeTab: string;
  onTabChange: (tab: string) => void;
}

const tabs = [
  ["dashboard", "Dashboard"],
  ["topics", "Topics"],
  ["sources", "Sources"],
  ["connection", "YouTube"],
  ["settings", "Settings"],
  ["runs", "Runs"]
] as const;

export function Layout({ activeTab, onTabChange, children }: PropsWithChildren<LayoutProps>) {
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <p className="eyebrow">Pi Curator</p>
          <h1>YouTube Hawaii Morning News</h1>
        </div>
        <nav>
          {tabs.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={activeTab === key ? "nav-link nav-link-active" : "nav-link"}
              onClick={() => onTabChange(key)}
            >
              {label}
            </button>
          ))}
        </nav>
      </aside>
      <main className="content">{children}</main>
    </div>
  );
}
