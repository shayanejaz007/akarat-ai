# App Store submission kit

Everything App Store Connect asks for, for Akarat.ai 1.0.8 (9) on iPhone, in English and Arabic.
**Start with [Akarat-App-Store-Kit.pdf](Akarat-App-Store-Kit.pdf)**: every field, the screenshots,
the App Privacy answers, the age rating and the review notes, in one document.

| Path | What it is |
| --- | --- |
| `icon/AppIcon-1024.png` | App Store icon, 1024 x 1024, no transparency |
| `screenshots/en/`, `screenshots/ar/` | 8 screenshots per language, 1320 x 2868 (6.9-inch iPhone). Upload in file order |
| `screenshots/raw/` | The app screens without headlines, captured at the iPhone 16 Pro Max size |
| `metadata/en/`, `metadata/ar/` | One `.txt` per App Store Connect field, ready to paste |
| `review-notes.txt` | App Review Information > Notes |

## Still to do

1. Merge the website changes to `main` so these are live: the updated
   [privacy policy](https://www.akarat.ai/en/privacy) and the new
   [support page](https://www.akarat.ai/en/support).
2. Create the App Review demo account and put its email and password in `review-notes.txt`.
3. Fill in the copyright line (your company's legal name) and the App Review contact.
4. On the Mac: build and upload.

   ```sh
   git pull
   cd mobile
   flutter pub get
   cd ios && pod install && cd ..
   flutter build ipa --release --dart-define-from-file=env/production.json
   open build/ios/archive/Runner.xcarchive   # Organizer: Distribute App > App Store Connect
   ```

5. In App Store Connect: paste the text fields, upload the screenshots, answer App Privacy,
   Age Rating and Content Rights from the PDF, choose the build, and Submit for Review.

## Rebuilding

The words live in `scripts/store/build_kit.py`, the screenshot headlines in
`scripts/store/compose.py`. After a change:

```sh
python scripts/store/compose.py     # screenshots (needs Chrome and Python Playwright)
python scripts/store/build_kit.py   # text files and the PDF
```
