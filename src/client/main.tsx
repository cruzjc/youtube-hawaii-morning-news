import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./api";
import { Layout } from "./components/Layout";
import { SectionCard } from "./components/SectionCard";
import type {
  AppSettings,
  DashboardResponse,
  Run,
  RunItem,
  Source,
  Topic,
  YouTubeConnection,
  YouTubeOAuthSetup
} from "./types";
import "./styles.css";

interface TopicFormState {
  name: string;
  enabled: boolean;
}

interface SourceFormState {
  topicId: string;
  kind: "channel" | "search";
  name: string;
  channelId: string;
  channelUrl: string;
  query: string;
  enabled: boolean;
  maxItems: string;
}

const emptyTopic: TopicFormState = {
  name: "",
  enabled: true
};

const emptySource: SourceFormState = {
  topicId: "",
  kind: "channel" as const,
  name: "",
  channelId: "",
  channelUrl: "",
  query: "",
  enabled: true,
  maxItems: ""
};

function formatDate(value: string | null): string {
  if (!value) {
    return "Not available";
  }

  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(value));
}

function consumeOAuthCallbackMessage(): string | null {
  const url = new URL(window.location.href);
  const connected = url.searchParams.get("connected");

  if (!connected) {
    return null;
  }

  const error = url.searchParams.get("error");
  const reason = url.searchParams.get("reason");

  url.searchParams.delete("connected");
  url.searchParams.delete("error");
  url.searchParams.delete("reason");
  window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);

  if (connected === "1") {
    return "YouTube account connected.";
  }

  switch (error) {
    case "invalid_state":
      return "The YouTube connection session expired or was rejected. Start the connection flow again.";
    case "missing_code":
      return "Google did not return an authorization code.";
    case "access_denied":
      return "Google access was denied. The YouTube account was not connected.";
    case "oauth_exchange_failed":
      return reason ? `Google OAuth exchange failed: ${reason}` : "Google OAuth exchange failed.";
    default:
      return reason ? `Google OAuth failed: ${reason}` : "Google OAuth failed.";
  }
}

function formatRunMessage(runs: Run[], label = "topic"): string {
  if (runs.length === 0) {
    return "No topics were run.";
  }

  const problemCount = runs.filter((run) => run.status !== "success").length;
  if (problemCount === 0) {
    return `Completed ${runs.length} ${label} run${runs.length === 1 ? "" : "s"}.`;
  }

  return `Finished ${runs.length} ${label} run${runs.length === 1 ? "" : "s"} with ${problemCount} issue${problemCount === 1 ? "" : "s"}.`;
}

function App() {
  const [activeTab, setActiveTab] = useState("dashboard");
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [connection, setConnection] = useState<YouTubeConnection | null>(null);
  const [oauthSetup, setOAuthSetup] = useState<YouTubeOAuthSetup | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [selectedRun, setSelectedRun] = useState<(Run & { items: RunItem[] }) | null>(null);
  const [topicForm, setTopicForm] = useState<TopicFormState>(emptyTopic);
  const [form, setForm] = useState<SourceFormState>(emptySource);
  const [editingTopicId, setEditingTopicId] = useState<number | null>(null);
  const [editingSourceId, setEditingSourceId] = useState<number | null>(null);
  const [testResults, setTestResults] = useState<Array<{ videoId: string; title: string; publishedAt: string; channelTitle: string }>>([]);
  const [testedSourceName, setTestedSourceName] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function refreshAll() {
    const [dashboardData, topicData, sourceData, settingsData, connectionData, oauthSetupData, runData] = await Promise.all([
      api.getDashboard(),
      api.getTopics(),
      api.getSources(),
      api.getSettings(),
      api.getConnection(),
      api.getOAuthSetup(),
      api.getRuns()
    ]);

    setDashboard(dashboardData);
    setTopics(topicData);
    setSources(sourceData);
    setSettings(settingsData);
    setConnection(connectionData);
    setOAuthSetup(oauthSetupData);
    setRuns(runData);
    setForm((current) => {
      const nextTopicId =
        current.topicId && topicData.some((topic) => topic.id === Number(current.topicId))
          ? current.topicId
          : topicData[0]
            ? String(topicData[0].id)
            : "";

      return {
        ...current,
        topicId: nextTopicId
      };
    });
  }

  useEffect(() => {
    const callbackMessage = consumeOAuthCallbackMessage();
    if (callbackMessage) {
      setMessage(callbackMessage);
      setActiveTab("connection");
    }
    void refreshAll();
  }, []);

  const latestRun = useMemo(() => runs[0] ?? null, [runs]);
  const topicById = useMemo(() => new Map(topics.map((topic) => [topic.id, topic])), [topics]);

  async function handleSaveTopic() {
    setBusy(true);
    setMessage(null);
    try {
      if (editingTopicId) {
        await api.updateTopic(editingTopicId, topicForm);
      } else {
        await api.createTopic(topicForm);
      }
      setTopicForm(emptyTopic);
      setEditingTopicId(null);
      await refreshAll();
      setMessage(editingTopicId ? "Topic updated." : "Topic saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to save topic.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteTopic(id: number) {
    setBusy(true);
    setMessage(null);
    try {
      await api.deleteTopic(id);
      if (editingTopicId === id) {
        setEditingTopicId(null);
        setTopicForm(emptyTopic);
      }
      await refreshAll();
      setMessage("Topic removed.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to delete topic.");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleTopic(topic: Topic) {
    setBusy(true);
    setMessage(null);
    try {
      await api.updateTopic(topic.id, {
        ...topic,
        enabled: !topic.enabled
      });
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to update topic.");
    } finally {
      setBusy(false);
    }
  }

  function handleEditTopic(topic: Topic) {
    setEditingTopicId(topic.id);
    setTopicForm({
      name: topic.name,
      enabled: topic.enabled
    });
    setActiveTab("topics");
  }

  async function handleSaveSource() {
    if (!form.topicId) {
      setMessage("Create a topic before saving sources.");
      return;
    }

    setBusy(true);
    setMessage(null);
    try {
      const payload = {
        topicId: Number(form.topicId),
        kind: form.kind,
        name: form.name,
        enabled: form.enabled,
        channelId: form.kind === "channel" ? form.channelId || null : null,
        channelUrl: form.kind === "channel" ? form.channelUrl || null : null,
        query: form.kind === "search" ? form.query || null : null,
        maxItems: form.maxItems ? Number(form.maxItems) : null
      };

      if (editingSourceId) {
        await api.updateSource(editingSourceId, payload);
      } else {
        await api.createSource(payload);
      }
      setForm({
        ...emptySource,
        topicId: topics[0] ? String(topics[0].id) : ""
      });
      setEditingSourceId(null);
      await refreshAll();
      setMessage(editingSourceId ? "Source updated." : "Source saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to save source.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSource(id: number) {
    setBusy(true);
    setMessage(null);
    try {
      await api.deleteSource(id);
      await refreshAll();
      setMessage("Source removed.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to delete source.");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleSource(source: Source) {
    setBusy(true);
    setMessage(null);
    try {
      await api.updateSource(source.id, {
        ...source,
        enabled: !source.enabled
      });
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to update source.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRunAllTopics() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await api.executeRun();
      await refreshAll();
      setMessage(formatRunMessage(result.runs));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Run failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRunTopic(topic: Topic) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await api.executeRun(topic.id);
      await refreshAll();
      setMessage(formatRunMessage(result.runs, topic.name));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Run failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleConnect() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await api.startOAuth();
      window.location.href = result.url;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to start YouTube OAuth.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    setBusy(true);
    setMessage(null);
    try {
      await api.deleteConnection();
      await refreshAll();
      setMessage("YouTube account disconnected.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to disconnect.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSettings() {
    if (!settings) {
      return;
    }

    setBusy(true);
    setMessage(null);
    try {
      const updated = await api.updateSettings(settings);
      setSettings(updated);
      await refreshAll();
      setMessage("Settings updated.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to update settings.");
    } finally {
      setBusy(false);
    }
  }

  async function handleViewRun(id: number) {
    setBusy(true);
    setMessage(null);
    try {
      const run = await api.getRun(id);
      setSelectedRun(run);
      setActiveTab("runs");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to load run.");
    } finally {
      setBusy(false);
    }
  }

  async function handleTestSource(source: Source) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await api.testSource(source.id);
      setTestResults(result.candidates);
      setTestedSourceName(source.name);
      setMessage(`Fetched ${result.candidates.length} candidate videos.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to test source.");
    } finally {
      setBusy(false);
    }
  }

  function handleEditSource(source: Source) {
    setEditingSourceId(source.id);
    setForm({
      topicId: String(source.topicId),
      kind: source.kind,
      name: source.name,
      channelId: source.channelId ?? "",
      channelUrl: source.channelUrl ?? "",
      query: source.query ?? "",
      enabled: source.enabled,
      maxItems: source.maxItems ? String(source.maxItems) : ""
    });
    setActiveTab("sources");
  }

  return (
    <Layout activeTab={activeTab} onTabChange={setActiveTab}>
      <div className="topbar">
        <div>
          <p className="eyebrow">LAN-only admin</p>
          <h2>Multi-topic YouTube playlist curator</h2>
        </div>
        <div className="topbar-actions">
          <button type="button" className="primary-button" onClick={() => void handleRunAllTopics()} disabled={busy}>
            Run all topics
          </button>
        </div>
      </div>

      {message ? <div className="message">{message}</div> : null}

      {activeTab === "dashboard" && dashboard ? (
        <div className="grid">
          <SectionCard title="Status" subtitle="Current automation state">
            <div className="stats">
              <div>
                <strong>{dashboard.connection.connected ? "Connected" : "Disconnected"}</strong>
                <p className="muted">YouTube account</p>
              </div>
              <div>
                <strong>{dashboard.topicCount}</strong>
                <p className="muted">Configured topics</p>
              </div>
              <div>
                <strong>{dashboard.enabledTopicCount}</strong>
                <p className="muted">Enabled topics</p>
              </div>
              <div>
                <strong>{dashboard.sourceCount}</strong>
                <p className="muted">Configured sources</p>
              </div>
              <div>
                <strong>{dashboard.nextRunLabel}</strong>
                <p className="muted">Next scheduled run</p>
              </div>
            </div>
          </SectionCard>
          <SectionCard title="Latest topic run" subtitle="Most recent playlist outcome">
            {latestRun ? (
              <>
                <p>
                  <strong>{latestRun.status.toUpperCase()}</strong> at {formatDate(latestRun.finishedAt ?? latestRun.startedAt)}
                </p>
                <p className="muted">
                  {(latestRun.topicName ?? "Legacy")} • {latestRun.playlistTitle ?? latestRun.errorSummary ?? "No playlist yet"}
                </p>
                <button type="button" className="link-button" onClick={() => void handleViewRun(latestRun.id)}>
                  View run details
                </button>
              </>
            ) : (
              <p className="muted">No runs yet.</p>
            )}
          </SectionCard>
        </div>
      ) : null}

      {activeTab === "topics" ? (
        <div className="grid two-column">
          <SectionCard title="Add topic" subtitle="Each topic creates its own playlist">
            {editingTopicId ? <p className="muted">Editing topic #{editingTopicId}</p> : null}
            <label>
              Topic name
              <input value={topicForm.name} onChange={(event) => setTopicForm({ ...topicForm, name: event.target.value })} />
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={topicForm.enabled}
                onChange={(event) =>
                  setTopicForm({
                    ...topicForm,
                    enabled: event.target.checked
                  })
                }
              />
              Enabled in scheduled runs
            </label>
            <button type="button" className="primary-button" onClick={() => void handleSaveTopic()} disabled={busy}>
              {editingTopicId ? "Update topic" : "Save topic"}
            </button>
            {editingTopicId ? (
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setEditingTopicId(null);
                  setTopicForm(emptyTopic);
                }}
              >
                Cancel edit
              </button>
            ) : null}
          </SectionCard>

          <SectionCard title="Configured topics" subtitle="Batch runs create one playlist per enabled topic">
            <div className="table">
              {topics.length === 0 ? <p className="muted">No topics configured.</p> : null}
              {topics.map((topic) => (
                <div className="list-row" key={topic.id}>
                  <div>
                    <strong>{topic.name}</strong>
                    <p className="muted">{topic.enabled ? "Enabled" : "Disabled"}</p>
                  </div>
                  <div className="actions">
                    <button type="button" onClick={() => void handleRunTopic(topic)}>
                      Run now
                    </button>
                    <button type="button" onClick={() => handleEditTopic(topic)}>
                      Edit
                    </button>
                    <button type="button" onClick={() => void handleToggleTopic(topic)}>
                      {topic.enabled ? "Disable" : "Enable"}
                    </button>
                    <button type="button" onClick={() => void handleDeleteTopic(topic.id)}>
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </SectionCard>
        </div>
      ) : null}

      {activeTab === "sources" ? (
        <div className="grid two-column">
          <SectionCard title="Add source" subtitle="Assign each source to exactly one topic">
            {editingSourceId ? <p className="muted">Editing source #{editingSourceId}</p> : null}
            <label>
              Topic
              <select value={form.topicId} onChange={(event) => setForm({ ...form, topicId: event.target.value })}>
                <option value="">Select a topic</option>
                {topics.map((topic) => (
                  <option key={topic.id} value={topic.id}>
                    {topic.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Source type
              <select value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value as "channel" | "search" })}>
                <option value="channel">Channel</option>
                <option value="search">Search</option>
              </select>
            </label>
            <label>
              Name
              <input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </label>
            {form.kind === "channel" ? (
              <>
                <label>
                  Channel ID
                  <input value={form.channelId} onChange={(event) => setForm({ ...form, channelId: event.target.value })} />
                </label>
                <label>
                  Channel URL
                  <input value={form.channelUrl} onChange={(event) => setForm({ ...form, channelUrl: event.target.value })} />
                </label>
              </>
            ) : (
              <label>
                Query
                <input value={form.query} onChange={(event) => setForm({ ...form, query: event.target.value })} />
              </label>
            )}
            <label>
              Max items
              <input
                type="number"
                min="1"
                max="100"
                value={form.maxItems}
                onChange={(event) => setForm({ ...form, maxItems: event.target.value })}
              />
            </label>
            <button type="button" className="primary-button" onClick={() => void handleSaveSource()} disabled={busy}>
              {editingSourceId ? "Update source" : "Save source"}
            </button>
            {editingSourceId ? (
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setEditingSourceId(null);
                  setForm({
                    ...emptySource,
                    topicId: topics[0] ? String(topics[0].id) : ""
                  });
                }}
              >
                Cancel edit
              </button>
            ) : null}
          </SectionCard>

          <SectionCard title="Configured sources" subtitle="Enabled sources participate in their topic playlist">
            <div className="table">
              {sources.length === 0 ? <p className="muted">No sources configured.</p> : null}
              {sources.map((source) => (
                <div className="list-row" key={source.id}>
                  <div>
                    <strong>{source.name}</strong>
                    <p className="muted">
                      {topicById.get(source.topicId)?.name ?? "Unknown topic"} •{" "}
                      {source.kind === "channel" ? source.channelId ?? source.channelUrl : source.query}
                    </p>
                  </div>
                  <div className="actions">
                    <button type="button" onClick={() => handleEditSource(source)}>
                      Edit
                    </button>
                    <button type="button" onClick={() => void handleTestSource(source)}>
                      Test
                    </button>
                    <button type="button" onClick={() => void handleToggleSource(source)}>
                      {source.enabled ? "Disable" : "Enable"}
                    </button>
                    <button type="button" onClick={() => void handleDeleteSource(source.id)}>
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {testedSourceName ? (
              <div className="test-results">
                <h3>Latest test: {testedSourceName}</h3>
                {testResults.length === 0 ? <p className="muted">No matching videos found in the current run window.</p> : null}
                {testResults.map((item) => (
                  <div className="list-row" key={item.videoId}>
                    <div>
                      <strong>{item.title}</strong>
                      <p className="muted">
                        {item.channelTitle} • {formatDate(item.publishedAt)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </SectionCard>
        </div>
      ) : null}

      {activeTab === "connection" && connection && oauthSetup ? (
        <SectionCard
          title="Connected YouTube account"
          subtitle="The Pi stores encrypted refresh tokens at rest and uses the OAuth redirect URI below."
          actions={
            connection.connected ? (
              <button type="button" onClick={() => void handleDisconnect()} disabled={busy}>
                Disconnect
              </button>
            ) : (
              <button
                type="button"
                className="primary-button"
                onClick={() => void handleConnect()}
                disabled={busy || !oauthSetup.canStartOAuth}
              >
                Connect account
              </button>
            )
          }
        >
          <p>
            <strong>Status:</strong> {connection.connected ? "Connected" : "Not connected"}
          </p>
          <p>
            <strong>Channel:</strong> {connection.channelTitle ?? "None"}
          </p>
          <p>
            <strong>Connected at:</strong> {formatDate(connection.connectedAt)}
          </p>
          <div className="setup-block">
            <p className="muted">Authorized redirect URI</p>
            <div className="code-block">
              <code>{oauthSetup.redirectUri}</code>
            </div>
          </div>
          {oauthSetup.warnings.length > 0 ? (
            <div className="warning-block">
              <p className="warning-title">Fix these OAuth setup issues first</p>
              <ul className="warning-list">
                {oauthSetup.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="setup-block">
            <p className="muted">Google Cloud checklist</p>
            <ol className="setup-steps">
              <li>Enable the YouTube Data API v3 in the Google Cloud project for this app.</li>
              <li>Create or edit a Web OAuth client and add the redirect URI shown above exactly.</li>
              <li>Use an HTTPS APP_BASE_URL for the Pi unless you are testing on localhost.</li>
              <li>Return here and use Connect account to authorize the YouTube channel that should own the playlists.</li>
            </ol>
          </div>
        </SectionCard>
      ) : null}

      {activeTab === "settings" && settings ? (
        <SectionCard title="Automation settings" subtitle="These settings apply to every topic playlist.">
          <div className="form-grid">
            <label>
              Run time (HST)
              <input
                value={settings.runTimeHst}
                onChange={(event) => setSettings({ ...settings, runTimeHst: event.target.value })}
              />
            </label>
            <label>
              Visibility
              <select
                value={settings.playlistVisibility}
                onChange={(event) =>
                  setSettings({
                    ...settings,
                    playlistVisibility: event.target.value as AppSettings["playlistVisibility"]
                  })
                }
              >
                <option value="public">Public</option>
                <option value="unlisted">Unlisted</option>
                <option value="private">Private</option>
              </select>
            </label>
            <label>
              Default max items per source
              <input
                type="number"
                min="1"
                max="100"
                value={settings.maxItemsPerSource ?? ""}
                onChange={(event) =>
                  setSettings({
                    ...settings,
                    maxItemsPerSource: event.target.value ? Number(event.target.value) : null
                  })
                }
              />
            </label>
          </div>
          <button type="button" className="primary-button" onClick={() => void handleSaveSettings()} disabled={busy}>
            Save settings
          </button>
        </SectionCard>
      ) : null}

      {activeTab === "runs" ? (
        <div className="grid two-column">
          <SectionCard title="Recent runs" subtitle="Latest 50 topic runs">
            <div className="table">
              {runs.map((run) => (
                <div className="list-row" key={run.id}>
                  <div>
                    <strong>{run.playlistTitle ?? `${run.topicName ?? "Legacy"} run ${run.id}`}</strong>
                    <p className="muted">
                      {run.topicName ?? "Legacy"} • {run.status} • {formatDate(run.finishedAt ?? run.startedAt)}
                    </p>
                  </div>
                  <button type="button" onClick={() => void handleViewRun(run.id)}>
                    View
                  </button>
                </div>
              ))}
            </div>
          </SectionCard>

          <SectionCard title="Run details" subtitle="Published and skipped items">
            {!selectedRun ? (
              <p className="muted">Select a run to inspect its items.</p>
            ) : (
              <>
                <p>
                  <strong>{selectedRun.playlistTitle ?? `Run ${selectedRun.id}`}</strong>
                </p>
                <p className="muted">Topic: {selectedRun.topicName ?? "Legacy"}</p>
                {selectedRun.errorSummary ? <p className="muted">{selectedRun.errorSummary}</p> : null}
                {selectedRun.playlistUrl ? (
                  <p>
                    <a href={selectedRun.playlistUrl} target="_blank" rel="noreferrer">
                      Open playlist
                    </a>
                  </p>
                ) : null}
                <div className="table">
                  {selectedRun.items.map((item) => (
                    <div className="list-row" key={item.id}>
                      <div>
                        <strong>{item.title}</strong>
                        <p className="muted">
                          {item.decision} • {item.channelTitle ?? "Unknown channel"}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </SectionCard>
        </div>
      ) : null}
    </Layout>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(<App />);
