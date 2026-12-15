const icon = (path: string) => () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={path} />
  </svg>
);

export const ChatIcon = icon('M21 12a8 8 0 0 1-8 8H4l2-3.2A8 8 0 1 1 21 12ZM9 11h8M9 14.5h5');
export const CloseIcon = icon('M6 6l12 12M18 6 6 18');
export const NewIcon = icon('M12 5v14M5 12h14');
export const SendIcon = icon('M12 19V5M5.5 11.5 12 5l6.5 6.5');
export const StopIcon = icon('M7 7h10v10H7z');
const THUMB =
  'M7 11v9H4v-9h3Zm0 0 4-7a2 2 0 0 1 3 2l-1 4h5a2 2 0 0 1 2 2.4l-1.3 6A2 2 0 0 1 16.7 20H7';
export const UpIcon = icon(THUMB);
export const DownIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={THUMB} transform="rotate(180 12 12)" />
  </svg>
);
