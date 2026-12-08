# Voice Studio

Draft Hindi shorts, import plain text, and download narration as TXT or WAV.

## Browser version

1. Clone or download this repository.
2. From the repository folder, run `python -m http.server 8000 --bind 127.0.0.1 --directory public`, or open `public/index.html` with VS Code Live Server.
3. Open [http://127.0.0.1:8000](http://127.0.0.1:8000/) if using Python. Enter your own [Google AI Studio API key](https://aistudio.google.com/app/apikey) in the page.
4. Draft a topic or paste narration, then download the TXT or WAV.

The browser sends the key and generation inputs directly to Google's Gemini API. It does not store the key across reloads. Availability, quotas and billing depend on your Google project. Use a Free Tier project if you only want free usage.
