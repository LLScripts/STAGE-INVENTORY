import { HelpCircle, ScanLine } from 'lucide-react';

export function HelpPage() {
  return <div className="page-stack">
    <header className="page-heading"><h1>Hilfe</h1><p>Arbeitsabläufe und Tastenkombinationen</p></header>
    <div className="settings-grid">
      <section className="panel"><h2><HelpCircle size={19} /> Inventar erfassen</h2>
        <p>Wähle oben den Bereich und öffne „Inventar“. Für einen neuen Gegenstand reichen Bezeichnung und Typ. Im Katalog verwaltest du Kategorien, Vorlagen und eigene Datenfelder.</p>
        <p>Personen mit Änderungsrechten können eingescannte Hersteller-Codes im Scanner oder im Gegenstand zuordnen. Über „Etikett erstellen“ gelangst du zur Vorschau und zum Druck.</p>
      </section>
      <section className="panel"><h2><ScanLine size={19} /> Scannen und Inventur</h2>
        <p>Setze den Fokus auf das Codefeld. Ein USB- oder Bluetooth-Tastaturscanner kann den Code eingeben und mit Enter bestätigen. Alternativ startest du im Scanner die Kamera.</p>
        <p>Starte in „Inventuren“ einen Soll-Snapshot. Vergleiche die Istwerte, prüfe Abweichungen und bestätige den Abschluss. Berichte stehen als CSV und PDF bereit.</p>
      </section>
      <section className="panel"><h2>Offline und Synchronisierung</h2>
        <p>Öffne den Bereich online, damit der Browser eine lokale Kopie erhält. Offline erfasste Gegenstände haben eine vorläufige Kennzeichnung. Die endgültige Inventarnummer wird vom Server vergeben.</p>
        <p>Über das Wolkensymbol prüfst du offene Vorgänge und Konflikte. Ausleihen, Reservierungen und physischer Druck benötigen den Server.</p>
      </section>
      <section className="panel"><h2>Drucken</h2>
        <p>Im Druckcenter erzeugst du einen Einmalcode für den Print Agent. Nach der Kopplung wählst du die gemeldete Windows-Warteschlange und bestätigst die tatsächlich eingelegte Rolle.</p>
        <p>Bestätige die physische Ausgabe nach Sichtprüfung. Prüfe bei unklarem Status den Drucker vor einem Nachdruck.</p>
      </section>
    </div>
    <section className="panel"><h2>Tastenkombinationen</h2>
      <ul className="entry-list">{[
        ['Strg+K', 'Globale Suche'], ['Strg+N', 'Gegenstand erfassen'], ['Strg+S', 'Aktuelles Formular speichern'],
        ['Strg+P', 'Etikett öffnen'], ['Strg+D', 'Gegenstand duplizieren'], ['F2', 'Gegenstand bearbeiten'],
        ['F4', 'Scanner öffnen'], ['Esc', 'Ansicht schließen'], ['Entf', 'Archivieren nach Bestätigung'],
      ].map(([shortcut, description]) => <li key={shortcut}><kbd>{shortcut}</kbd><span>{description}</span></li>)}</ul>
    </section>
  </div>;
}
