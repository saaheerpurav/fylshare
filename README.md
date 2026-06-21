# FylShare

FylShare is a local Wi-Fi transfer app for moving files and text between a Windows PC and a phone.

The PC app shows a QR code. A phone on the same Wi-Fi network scans it and opens a browser page for sending and receiving files or text. Transfers stay on the local network and do not use cloud storage.

## Features

- Phone to PC file transfer
- PC to phone file sharing
- Phone to PC text transfer with copy button in the PC app
- PC to phone text sharing
- Direct local network transfer
- Streamed uploads using `busboy`
- Real upload and receive progress with transfer speed
- PC drag-and-drop sharing
- One-page desktop interface
- Session-only transfer lists
- Received files save directly to the Windows Desktop

## Requirements

- Windows
- Node.js and npm
- Phone and PC connected to the same Wi-Fi network

## Install

```powershell
cd C:\Users\saahe\Desktop\Programming\Apps\FylShare\fylshare
npm install
```

## Run

```powershell
npm run dev
```

The desktop app opens as a maximized window. Scan the QR code with your phone to open the transfer page.

## Usage

### Phone to PC

1. Open FylShare on the PC.
2. Scan the QR code from the phone.
3. Use the phone page to send photos, videos, files, or text.
4. Files are saved directly to the Windows Desktop.
5. Text appears in the PC app with a copy button and is not saved as a file.

### PC to phone

1. Drag files into the PC app or choose files manually.
2. The files appear on the phone page.
3. Download or open them from the phone.
4. Add text in the PC app to make it available for copying on the phone.

## Scripts

```powershell
npm run dev
```

Starts the Electron desktop app and local transfer server.

```powershell
npm run check
```

Runs JavaScript syntax checks for the main Electron process, preload script, and transfer server.

```powershell
npm run pack
```

Creates an unpacked desktop build using Electron Builder.

```powershell
npm run dist
```

Creates a packaged Windows build using Electron Builder.
