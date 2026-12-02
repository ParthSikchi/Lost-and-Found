import { useEffect, useRef, useState, type FormEvent } from "react";
import { collection, doc, getDoc, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { auth, db } from "../../firebase.js";
import { callBackend } from "../../services/backend.js";

type Conversation = { id: string; itemName: string; ownerId: string; finderId: string; closed: boolean };
type Message = { id: string; senderId: string; text: string; createdAt?: { toDate(): Date } };
const errorText = (error: unknown) => error instanceof Error ? error.message : "Unable to complete this action. Please try again.";

function Chat({ conversation }: { conversation: Conversation }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [calling, setCalling] = useState(false);
  const [contactNotice, setContactNotice] = useState("");
  const [sharedPhone, setSharedPhone] = useState<string | null>(null);
  const pending = useRef<{ messageId: string; text: string } | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    setSharedPhone(null);
    setContactNotice("");
    // Ignore a contact lookup that finishes after the handover closes.
    generation.current++;
  }, [conversation.closed]);
  useEffect(() => {
    if (!sharedPhone) return;
    const timer = window.setTimeout(() => setSharedPhone(null), 60_000);
    return () => window.clearTimeout(timer);
  }, [sharedPhone]);
  useEffect(() => {
    generation.current++;
    const unsubscribe = onSnapshot(query(collection(db, "conversations", conversation.id, "messages"), orderBy("createdAt", "desc"), limit(100)), snapshot => {
      setMessages(snapshot.docs.map(item => ({ id: item.id, ...item.data() }) as Message).reverse());
      setLoading(false); setError("");
    }, failure => { setError(errorText(failure)); setLoading(false); });
    return () => { generation.current++; unsubscribe(); };
  }, [conversation.id]);
  async function send(event: FormEvent) {
    event.preventDefault();
    if (sending || !text.trim() || conversation.closed) return;
    setSending(true); setError("");
    if (!pending.current || pending.current.text !== text.trim()) pending.current = { messageId: crypto.randomUUID(), text: text.trim() };
    try {
      await callBackend("sendChatMessage", { claimId: conversation.id, ...pending.current });
      setText(""); pending.current = null;
    } catch (failure) { setError(errorText(failure)); }
    finally { setSending(false); }
  }
  async function call() {
    setCalling(true); setContactNotice(""); setSharedPhone(null);
    const current = generation.current;
    try {
      const data = await callBackend<{ claimId: string }, { phone: string | null }>("getChatContact", { claimId: conversation.id });
      if (current !== generation.current) return;
      if (data.phone && /^\+[1-9]\d{7,14}$/.test(data.phone)) setSharedPhone(data.phone);
      else setContactNotice("The other person has not enabled phone sharing. Ask them in chat to open My phone sharing preferences, enter their number with country code, enable sharing, and save.");
    } catch (failure) { if (current === generation.current) setContactNotice(errorText(failure)); }
    finally { setCalling(false); }
  }
  async function copyNumber() {
    if (!sharedPhone || conversation.closed) return;
    try {
      await navigator.clipboard.writeText(sharedPhone);
      setContactNotice("Number copied. You can dial it from your phone.");
    } catch {
      setContactNotice("Copy is unavailable in this browser. Select the displayed number and copy it manually.");
    }
  }
  return <section className="private-chat" aria-label="Private conversation">
    <h2>{conversation.itemName}</h2>
    <p>You are the {conversation.ownerId === auth.currentUser?.uid ? "owner" : "finder"}. Only you and the other participant can read these messages.</p>
    {conversation.closed ? <p role="status">Return completed. This conversation is read-only and phone sharing is closed.</p> : <button className="secondary-button" disabled={calling} onClick={() => void call()}>{calling ? "Checking contact…" : `Call ${conversation.ownerId === auth.currentUser?.uid ? "finder" : "owner"}`}</button>}
    {contactNotice && <p role="status">{contactNotice}</p>}
    {!conversation.closed && sharedPhone && <div role="group" aria-label="Shared phone number">
      <p>Shared phone number: <strong>{sharedPhone}</strong></p>
      <a className="secondary-button" href={`tel:${sharedPhone}`}>Open dialer</a>{" "}
      <button className="secondary-button" onClick={() => void copyNumber()}>Copy number</button>
      <p>On mobile, Open dialer requests your phone's calling app. On a computer, a calling app must be configured; otherwise copy the number and dial it on your phone. This preview expires after one minute; press Call again to check sharing.</p>
    </div>}
    <p>Latest 100 messages. Arrange collection here; never send passwords or full identity documents.</p>
    {loading && <p>Loading messages…</p>}
    {error && <p role="alert">{error}</p>}
    <ol className="chat-messages" aria-label="Messages" aria-live="polite">
      {messages.map(message => <li key={message.id} className={message.senderId === auth.currentUser?.uid ? "chat-mine" : ""}>
        <strong>{message.senderId === auth.currentUser?.uid ? "You" : "Other participant"}</strong>
        <p>{message.text}</p><small>{message.createdAt?.toDate().toLocaleString()}</small>
      </li>)}
    </ol>
    {!loading && !messages.length && <p>No messages yet.</p>}
    {!conversation.closed && <form onSubmit={event => void send(event)}>
      <label>Message<textarea required maxLength={2000} value={text} disabled={sending} onChange={event => setText(event.target.value)} /></label>
      <button className="primary-button" disabled={sending || !text.trim()}>{sending ? "Sending…" : "Send message"}</button>
    </form>}
  </section>;
}

export default function MessagesPage() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [phone, setPhone] = useState("");
  const [sharePhone, setSharePhone] = useState(false);
  const [contactReady, setContactReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    let active = true;
    setLoading(true); setError(""); setContactReady(false);
    void callBackend("syncMyConversations", {}).catch(failure => { if (active) setError(errorText(failure)); });
    const unsubscribe = onSnapshot(query(collection(db, "conversations"), where("participantIds", "array-contains", uid)), snapshot => {
      setConversations(snapshot.docs.map(item => ({ id: item.id, ...item.data() }) as Conversation)); setLoading(false);
    }, failure => { setError(errorText(failure)); setLoading(false); });
    void getDoc(doc(db, "privateContacts", uid)).then(snapshot => {
      if (!active) return;
      setPhone(snapshot.data()?.phone ?? ""); setSharePhone(snapshot.data()?.sharePhone === true); setContactReady(true);
    }).catch(failure => { if (active) setError(errorText(failure)); });
    return () => { active = false; unsubscribe(); };
  }, [retry]);
  async function save(event: FormEvent) {
    event.preventDefault(); setSaving(true); setNotice("");
    try {
      await callBackend("saveContactPreferences", { phone: phone.trim(), sharePhone });
      setNotice("Contact preferences saved.");
    } catch (failure) { setNotice(errorText(failure)); }
    finally { setSaving(false); }
  }
  const current = conversations.find(item => item.id === selected);
  return <section className="page-section">
    <h1>Messages & contact</h1><p>Private conversations become available when the assigned reviewer approves a claim.</p>
    {error && <div role="alert">{error} <button onClick={() => setRetry(value => value + 1)}>Retry</button></div>}
    <details className="contact-settings"><summary>My phone sharing preferences</summary>
      <form onSubmit={event => void save(event)}><fieldset disabled={!contactReady || saving}>
        <label>Phone number (optional)<input type="tel" autoComplete="tel" maxLength={16} placeholder="+919876543210" value={phone} onChange={event => setPhone(event.target.value)} /></label>
        <label className="contact-consent"><input type="checkbox" checked={sharePhone} onChange={event => setSharePhone(event.target.checked)} /> Share my number with the other participant in my approved claims until return.</label>
        <p>Sharing is off by default. Turning it off prevents future requests, but cannot erase a number someone already saved. Numbers are not verified. Calls use your device's dialer.</p>
        <button className="primary-button">{saving ? "Saving…" : "Save contact preferences"}</button>
      </fieldset></form>{notice && <p role="status">{notice}</p>}
    </details>
    {loading ? <p>Loading conversations…</p> : !conversations.length ? <p>No approved-claim conversations yet.</p> : <div className="chat-layout">
      <nav aria-label="Conversations">{conversations.map(item => <button className="secondary-button" key={item.id} aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}>{item.itemName} — {item.closed ? "Closed" : "Arrange collection"}</button>)}</nav>
      {current ? <Chat key={current.id} conversation={current} /> : <p>Select a conversation.</p>}
    </div>}
  </section>;
}
