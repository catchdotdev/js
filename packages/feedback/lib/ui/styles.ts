// All CSS lives inside the widget's shadow roots, so it can't leak into or out of the
// host page. `:host { all: initial }` resets inherited styles for predictability.

export const LAUNCHER_ICON_PATH =
  'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z';

export const CHECK_ICON_PATH = 'M20 6 9 17l-5-5';

export const LAUNCHER_STYLES = `
:host { all: initial; }
.cd-layer {
  position: fixed;
  inset: auto 0 0 auto;
  width: 0;
  height: 0;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  overflow: visible;
}
.cd-layer::backdrop { background: transparent; pointer-events: none; }
.cd-launcher {
  pointer-events: auto;
  position: fixed;
  bottom: 20px;
  right: 20px;
  width: 48px;
  height: 48px;
  border-radius: 9999px;
  border: none;
  background: #18181b;
  color: #fafafa;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25);
  font-family: system-ui, -apple-system, sans-serif;
  transition: transform 0.12s ease, background 0.12s ease;
}
.cd-launcher:hover { background: #27272a; transform: translateY(-1px); }
.cd-launcher:active { transform: translateY(0); }
.cd-launcher:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }
`;

export const REPORTER_STYLES = `
:host { all: initial; }
* { box-sizing: border-box; }
.cd-modal {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  overflow: visible;
}
.cd-modal::backdrop { background: transparent; }
.cd-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  font-family: system-ui, -apple-system, sans-serif;
  color: #18181b;
}
.cd-dialog {
  background: #ffffff;
  border-radius: 12px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
  width: 100%;
  max-width: 480px;
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.cd-header {
  padding: 16px 20px;
  font-size: 16px;
  font-weight: 600;
  border-bottom: 1px solid #e4e4e7;
}
.cd-body { padding: 16px 20px; overflow-y: auto; }
.cd-preview {
  position: relative;
  border: 1px solid #e4e4e7;
  border-radius: 8px;
  overflow: hidden;
  margin-bottom: 8px;
  background: #f4f4f5;
}
.cd-shot { display: block; width: 100%; height: auto; }
.cd-draw { position: absolute; top: 0; left: 0; touch-action: none; cursor: crosshair; }
.cd-toolbar { display: flex; gap: 8px; margin-bottom: 12px; }
.cd-tool {
  font-size: 13px;
  padding: 4px 10px;
  border: 1px solid #d4d4d8;
  border-radius: 6px;
  background: #ffffff;
  color: #3f3f46;
  cursor: pointer;
}
.cd-tool:hover:not(:disabled) { background: #f4f4f5; }
.cd-tool:disabled { opacity: 0.6; cursor: default; }
.cd-tool-end { margin-left: auto; }
.cd-hint { font-size: 13px; color: #71717a; margin-bottom: 12px; }
.cd-textarea {
  width: 100%;
  min-height: 90px;
  resize: vertical;
  padding: 10px 12px;
  font: inherit;
  font-size: 14px;
  border: 1px solid #d4d4d8;
  border-radius: 8px;
  color: #18181b;
}
.cd-textarea:focus { outline: 2px solid #3b82f6; outline-offset: -1px; border-color: #3b82f6; }
.cd-textarea.cd-invalid { border-color: #ef4444; outline-color: #ef4444; }
.cd-field { margin-top: 12px; }
.cd-label-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 6px;
  font-size: 12px;
}
.cd-label { font-weight: 600; color: #52525b; }
.cd-optional { color: #71717a; }
.cd-input {
  width: 100%;
  padding: 10px 12px;
  font: inherit;
  font-size: 14px;
  border: 1px solid #d4d4d8;
  border-radius: 8px;
  background: #ffffff;
  color: #18181b;
}
.cd-input:focus { outline: 2px solid #3b82f6; outline-offset: -1px; border-color: #3b82f6; }
.cd-error {
  display: none;
  margin-top: 10px;
  padding: 8px 12px;
  font-size: 13px;
  color: #b91c1c;
  background: #fef2f2;
  border: 1px solid #fecaca;
  border-radius: 8px;
}
.cd-error.cd-visible { display: block; }
.cd-sent {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 16px 0 8px;
}
.cd-sent-check {
  width: 48px;
  height: 48px;
  border-radius: 9999px;
  background: #dcfce7;
  color: #15803d;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 12px;
}
.cd-sent-title { font-size: 16px; font-weight: 600; color: #18181b; }
.cd-sent-text { margin-top: 4px; font-size: 13px; color: #52525b; }
.cd-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid #e4e4e7;
}
.cd-btn {
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  padding: 8px 16px;
  border-radius: 8px;
  cursor: pointer;
  border: 1px solid transparent;
}
.cd-btn:disabled { opacity: 0.6; cursor: default; }
.cd-btn-secondary { background: #ffffff; border-color: #d4d4d8; color: #3f3f46; }
.cd-btn-secondary:hover:not(:disabled) { background: #f4f4f5; }
.cd-btn-primary { background: #18181b; color: #fafafa; }
.cd-btn-primary:hover:not(:disabled) { background: #27272a; }
.cd-btn:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }
`;
