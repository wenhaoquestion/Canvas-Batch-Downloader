# Canvas Batch Downloader

Canvas Batch Downloader is a Chrome/Edge Manifest V3 extension that lets a logged-in Canvas LMS user open a Canvas course page, select accessible linked files, and download them in a batch using the browser downloads API.

## What It Does

- Detects Canvas course pages such as `/courses/{course_id}/files`, `/modules`, and `/pages/...`.
- Uses your existing Canvas browser session to make same-origin Canvas API `GET` requests.
- Recursively crawls the course root folder, child folders, and files with pagination.
- Falls back to the flat course files endpoint if the folder tree cannot be loaded.
- Shows locked or hidden files as disabled when Canvas returns that metadata.
- Downloads selected files individually under `CanvasBatchDownloader/{courseId}/`.
- Optionally includes file items referenced from Modules.
- Includes file links embedded in Canvas Pages, including links discovered from visible course page links.
- Shows accessible count, byte, percentage, current-file, and transfer-speed progress while downloading.
- Can reveal the downloaded files in the system file manager when a batch finishes.
- Uses a movable, resizable window that reflows for narrow or short browser viewports.
- Displays visible links immediately and progressively adds folder, module, and page results as Canvas APIs finish.

## What It Does Not Do

- It does not bypass Canvas permissions, locks, prerequisites, hidden files, or authorization.
- It does not use or store Canvas API tokens.
- It does not read passwords, grades, messages, submissions, or unrelated user data.
- It does not send file metadata or file contents to any external server.
- It does not implement ZIP mode in the MVP.

## Privacy And Security

All API calls are same-origin requests to the Canvas site currently open in your browser, with normal browser credentials included. File downloads are started through `chrome.downloads.download`, allowing the browser and Canvas session to handle redirects and authentication. The extension rejects arbitrary external download URLs and keeps all paths inside `CanvasBatchDownloader/`.

## Install From Source

```sh
npm install
npm run build
```

Then open Chrome or Edge:

1. Go to `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked**.
4. Select the generated `dist` folder.

## Usage

1. Log in to Canvas.
2. Open a course page, module page, or Canvas page that links to course files.
3. Click **Batch Download Files**.
4. Wait for files to load.
5. Select files or folders.
6. Choose whether to preserve Canvas folder structure.
7. Optionally enable **Open folder when finished**.
8. Click **Download selected**.

The download window can be dragged from its title bar and resized from the bottom-right handle. Its file table and progress area automatically reflow as the window becomes narrower.

## Custom Canvas Domains

The extension auto-runs on HTTPS pages whose path looks like `/courses/{id}`, including custom school Canvas domains such as `canvas.ucsd.edu`. The content script still performs runtime guards and exits on non-course pages.

## Troubleshooting

- **Button does not appear:** Confirm the page URL contains `/courses/{id}` and that the extension has permission to run on the Canvas domain.
- **Files do not load:** Refresh the Canvas page. If files are embedded in course pages, keep **Include Pages** checked.
- **401 or 403:** You may need to log in again, or your Canvas account may not have access.
- **429:** Canvas is rate limiting requests. Wait a bit and retry.
- **Downloads blocked:** Check Chrome/Edge download settings and whether multiple automatic downloads are allowed.
- **Custom Canvas domain:** Rebuild and reload the unpacked extension after manifest changes, then refresh the Canvas course page.

## Known Limitations

- Only files the current Canvas user can already access can be downloaded.
- Canvas Pages are scanned from same-origin Canvas page links and the Pages API when available; locked pages or pages your account cannot view are skipped.
- Individual-download mode is the primary and most reliable flow.
- ZIP downloads are not included because Canvas download URLs may redirect to signed cross-origin URLs that are unreliable to fetch from extension code.
- Canvas instances can customize UI, permissions, and lock behavior, so some pages may need local adjustment.

## Development

```sh
npm run typecheck
npm test
npm run build
```

The project uses TypeScript strict mode, esbuild for MV3 bundling, and Vitest for unit tests.
