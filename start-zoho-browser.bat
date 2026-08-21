@echo off
cd /d "%~dp0"

echo Opening a Zoho browser window for template syncing...
echo Log into Zoho in the window that opens, then leave it running.
echo "Sync from Zoho" (and the scheduled sync) will use this session.

npm run launch-zoho-browser --workspace apps/api
