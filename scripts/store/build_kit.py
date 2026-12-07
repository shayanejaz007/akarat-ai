"""The App Store submission kit: every text field, and one PDF with all of it.

    python scripts/store/compose.py     # the screenshots, first
    python scripts/store/build_kit.py   # the text files and the PDF

Writes, under store/app-store/:
  metadata/{en,ar}/*.txt     one file per App Store Connect field, to paste
  Akarat-App-Store-Kit.pdf   everything in one document, screenshots included

Each field is checked against Apple's limit; a field over it stops the build.
The words here describe what the app does today: change them with the app.
"""

import base64
import html
import io
import pathlib

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
STORE = ROOT / "store" / "app-store"
FONTS = ROOT / "mobile" / "assets" / "fonts"
CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe"

VERSION = "1.0.9"
BUILD = "11"
BUNDLE = "ai.akarat.app"
SITE = "https://www.akarat.ai"

# Apple's limits, in characters.
LIMITS = {"name": 30, "subtitle": 30, "promotional_text": 170, "keywords": 100,
          "description": 4000, "whats_new": 4000}

META = {
    "en": {
        "name": "Akarat.ai: Jordan Real Estate",
        "subtitle": "Homes to buy and rent, with AI",
        "promotional_text": "Ask Property AI for the home you want, in Arabic or English, typed or out loud. It searches every listing on Akarat.ai and answers with the ones that fit.",
        # Words already in the name are indexed anyway; no spaces after commas.
        "keywords": "property,apartment,villa,house,rent,buy,amman,aqaba,irbid,zarqa,flat,land,mortgage,homes,listing,ai",
        "description": """Akarat.ai is the easier way to find a home in Jordan. Search apartments, villas, houses and land for sale or rent, see every listing on the map with its price, and ask Property AI when you are not sure where to start.

ASK PROPERTY AI
Describe what you want in plain words, in Arabic or English: "a 3-bedroom apartment in Abdoun under 150,000 JOD". Property AI searches the listings on Akarat.ai, answers with the ones that fit and says why each one fits. Ask follow-up questions, compare areas, or weigh up an investment.

JUST ASK, OUT LOUD
Tap the microphone and talk. Property AI answers in a natural voice, in Arabic or English, and everything said is also written in the chat with the listings.

EVERY HOME ON THE MAP
Zoomed out, every listing is a marker; zoom in and the prices appear. Choose buy, rent or daily, and filter by type, price, size and rooms.

THE DETAILS THAT MATTER
Photos, size, bedrooms, bathrooms, facilities and location, on one page. Owners can show an approximate area instead of their exact address.

KNOW YOUR MONTHLY PAYMENT
Listings for sale show an estimated monthly payment. Change the down payment, interest rate and term to see what fits your budget.

SAVE AND COMPARE
Save the homes you like and compare up to four side by side: price, price per m², monthly payment, rooms, area and more, with the best of each marked.

DAILY RENTALS
Find furnished apartments by the night, see which nights are free, and send a booking request with your dates.

LIST YOUR PROPERTY
Publish a listing with photos, video and its location in a few minutes. Akarat.ai can translate your title and description between Arabic and English.

HOME SERVICES
Moving, cleaning, pest control, renovation, repairs and more. Tell us what needs doing and where; our team calls you to arrange it, and nothing is booked or priced until you agree.

YOUR DATA, YOUR CHOICE
Property AI asks your permission before anything you ask is shared with the AI services behind it, and you can switch it off at any time in Profile. You can delete your account from inside the app.

Akarat.ai works in Arabic and English.""",
        "whats_new": "Talk to Property AI in Arabic or English without choosing a language: it follows whichever you speak, even mid-sentence. Answers start sooner and are read as they are written, and you can cut in just by talking. Property AI asks your permission again, because your voice now goes to ElevenLabs to be written down. Listings the Akarat team has checked now carry a Verified seal on their photo.",
        "support_url": f"{SITE}/en/support",
        "marketing_url": SITE,
        "privacy_url": f"{SITE}/en/privacy",
    },
    "ar": {
        "name": "أكارات: عقارات الأردن",
        "subtitle": "بيوت للبيع والإيجار بالذكاء",
        "promotional_text": "اسأل مستشار العقارات عن البيت الذي تريده، بالعربية أو الإنجليزية، كتابةً أو بصوتك. يبحث في كل إعلانات أكارات ويجيبك بما يناسبك.",
        "keywords": "عقار,عقارات,شقة,شقق,فيلا,بيت,بيوت,ايجار,للبيع,عمان,العقبة,اربد,الزرقاء,اراضي,سكن,تمويل,شقق للايجار",
        "description": """أكارات هي الطريقة الأسهل لإيجاد بيت في الأردن. ابحث عن شقق وفلل وبيوت وأراضٍ للبيع أو الإيجار، وشاهد كل إعلان على الخريطة بسعره، واسأل مستشار العقارات الذكي حين لا تعرف من أين تبدأ.

اسأل مستشار العقارات
صِف ما تريده بكلماتك، بالعربية أو الإنجليزية: «بدي شقة 3 غرف نوم بعبدون بأقل من 150 ألف دينار». يبحث المستشار في إعلانات أكارات، ويجيبك بما يناسبك ويشرح لماذا يناسبك كل منها. واسأله أسئلة متابعة، أو قارن بين المناطق، أو قيّم استثماراً.

اسأل بصوتك
اضغط على الميكروفون وتكلّم. يجيبك المستشار بصوت طبيعي بالعربية أو الإنجليزية، وكل ما يُقال يُكتب أيضاً في المحادثة مع الإعلانات.

كل البيوت على الخريطة
عند التصغير يظهر كل إعلان كعلامة، وعند التكبير تظهر الأسعار. اختر شراء أو إيجار أو يومي، وصفِّ حسب النوع والسعر والمساحة وعدد الغرف.

التفاصيل المهمة
الصور والمساحة وغرف النوم والحمامات والمرافق والموقع، في صفحة واحدة. ويمكن للمالك أن يعرض منطقة تقريبية بدل عنوانه الدقيق.

اعرف قسطك الشهري
تعرض إعلانات البيع قسطاً شهرياً تقديرياً. غيّر الدفعة الأولى والفائدة والمدة لترى ما يناسب ميزانيتك.

احفظ وقارن
احفظ البيوت التي تعجبك وقارن بين أربعة منها جنباً إلى جنب: السعر، والسعر للمتر، والقسط الشهري، والغرف، والمساحة وغيرها، مع تمييز الأفضل في كل منها.

الإيجار اليومي
اعثر على شقق مفروشة بالليلة، وشاهد الليالي المتاحة، وأرسل طلب حجز بتواريخك.

أضف عقارك
انشر إعلانك بالصور والفيديو والموقع في دقائق. ويمكن لأكارات ترجمة العنوان والوصف بين العربية والإنجليزية.

خدمات المنزل
النقل والتنظيف ومكافحة الحشرات والترميم والصيانة وغيرها. أخبرنا بما تحتاجه وأين؛ يتصل بك فريقنا لترتيبه، ولا يُحجز شيء ولا يُسعَّر قبل موافقتك.

بياناتك واختيارك
يطلب مستشار العقارات إذنك قبل مشاركة أي شيء تسأله مع خدمات الذكاء الاصطناعي التي يعمل بها، ويمكنك إيقافه في أي وقت من الملف الشخصي. ويمكنك حذف حسابك من داخل التطبيق.

أكارات يعمل بالعربية والإنجليزية.""",
        "whats_new": "احكِ مع مستشار العقارات بالعربي أو بالإنجليزي من غير ما تختار لغة: بيلحقك بأي لغة بتحكيها، حتى لو خلطت بينهم. والإجابات صارت تبدأ أسرع وتنقرأ وهي تنكتب، وبتقدر تقاطعه بس بالكلام. وسيطلب المستشار إذنك من جديد، لأن صوتك صار يصل إلى ElevenLabs ليُكتب نصاً. والعقارات اللي تحقّق منها فريق أكارات صار عليها ختم «موثّق» على صورتها.",
        "support_url": f"{SITE}/ar/support",
        "marketing_url": f"{SITE}/ar",
        "privacy_url": f"{SITE}/ar/privacy",
    },
}

FIELD_TITLES = {
    "name": "App name", "subtitle": "Subtitle", "promotional_text": "Promotional text",
    "keywords": "Keywords", "description": "Description", "whats_new": "What's New in this version",
    "support_url": "Support URL", "marketing_url": "Marketing URL", "privacy_url": "Privacy Policy URL",
}

APP_INFO = [
    ("Platform", "iOS, iPhone only"),
    ("Bundle ID", BUNDLE),
    ("Team ID", "HH9KHW7BFP"),
    ("Version / build", f"{VERSION} ({BUILD})"),
    ("Minimum iOS", "15.0"),
    ("SKU (any unique text)", "akarat-ios"),
    ("Primary language", "English (U.S.), with an Arabic localization"),
    ("Primary category", "Lifestyle"),
    ("Secondary category", "Utilities (optional)"),
    ("Price", "Free. No in-app purchases, no subscriptions, no ads"),
    ("Copyright", "2026 [your company's legal name]"),
    ("Sign in with Apple", "Yes, alongside Google, email and phone"),
    ("Account deletion", "In the app: Profile, Delete account"),
]

SCREENSHOT_CAPTIONS = [
    ("01-ai", "Property AI answering a question with a listing"),
    ("02-map", "The map, zoomed in on Amman, prices on the markers"),
    ("03-listing", "A listing page"),
    ("04-voice", "A voice conversation with Property AI"),
    ("05-payment", "The monthly payment estimate"),
    ("06-compare", "Two saved homes compared"),
    ("07-home", "Home"),
    ("08-services", "Home services"),
]

PRIVACY = {
    "tracking": "No. The app does not track people across other companies' apps or websites, has no advertising, and no third-party analytics SDK. Do not add the App Tracking Transparency prompt.",
    "collected": [
        # (category, data type, purposes, linked to the person, used for tracking, note)
        ("Contact Info", "Name", "App Functionality", "Yes", "No", "Account profile; the name on an enquiry, booking or service request"),
        ("Contact Info", "Email Address", "App Functionality", "Yes", "No", "Account sign-in; optional on enquiries"),
        ("Contact Info", "Phone Number", "App Functionality", "Yes", "No", "Phone sign-in (code sent by Twilio); profile; enquiries, bookings and service requests"),
        ("Contact Info", "Physical Address", "App Functionality", "Yes", "No", "Where a requested home service is needed"),
        ("User Content", "Photos or Videos", "App Functionality", "Yes", "No", "Listing photos and video; photos added to a service request"),
        ("User Content", "Audio Data", "App Functionality", "No", "No", "In a voice conversation with Property AI, the microphone is streamed to ElevenLabs to be written down in Arabic or English; Akarat does not record or keep it, and it is not tied to the account"),
        ("User Content", "Other User Content", "App Functionality", "Yes", "No", "Listings, enquiries, booking and service requests, reports, and questions to Property AI"),
        ("Search History", "Search History", "App Functionality", "Yes", "No", "Questions to Property AI are sent to Anthropic to answer; Akarat keeps no copy"),
        ("Identifiers", "User ID", "App Functionality, Analytics", "Yes", "No", "The account's id"),
        ("Identifiers", "Device ID", "Analytics", "Yes", "No", "A random per-install id, used only to count app opens and listing views for Akarat's own admin panel"),
        ("Usage Data", "Product Interaction", "Analytics", "Yes", "No", "App opens and listing views, counted for Akarat's own admin panel"),
    ],
    "not_collected": [
        ("Location", "The My location button moves the map on the phone; the position is not sent or stored. A listing's pin is the property's location, which the owner chooses, and is declared under User Content."),
        ("Health, Financial Info, Contacts, Browsing History, Sensitive Info, Purchases, Diagnostics, Other Data", "Not collected."),
    ],
    "third_parties": "Anthropic (Claude) writes Property AI's answers and translates listings; ElevenLabs reads answers aloud (from the answer's text) and, in a voice conversation, writes down what is said, in Arabic or English. Both are covered by the permission sheet the app shows before the first use, and by the privacy policy.",
}

AGE_RATING = [
    ("Parental controls", "No"),
    ("Age assurance", "No"),
    ("Unrestricted web access", "No (links open in the phone's browser)"),
    ("User-generated content", "Yes: property listings published by owners, moderated; each has Report and Hide this advertiser"),
    ("Messaging and chat", "Yes: enquiries and booking requests to listing owners"),
    ("Advertising", "No"),
    ("Violence, sexual content, nudity, profanity, horror, alcohol/tobacco/drugs, gambling, contests, medical", "None"),
    ("Expected result", "Apple calculates it from these answers (most likely 13+ because of user-generated content and messaging)"),
]

EXPORT = [
    ("Uses encryption?", "Only the standard encryption built into iOS (HTTPS)."),
    ("Info.plist", "ITSAppUsesNonExemptEncryption = NO is already set, so App Store Connect does not ask on each build."),
    ("Documents to upload", "None."),
]

CONTENT_RIGHTS = "Yes, it shows third-party content: listings written and photographed by their owners, who grant Akarat.ai the right to display them under the Terms of Use, and links to public sources Property AI cites. Maps are Google Maps under Google's terms."

REVIEW_NOTES = """Akarat.ai is a property search and listing app for Jordan, in English and Arabic.

SIGN-IN
Searching, the map, listings, Property AI and services work without an account. Publishing a listing, enquiries and account deletion need one. Demo account:
  Email: [to be created]
  Password: [to be created]
Sign in with Apple is offered on the sign-in screen next to Google.

AI FEATURES (guideline 5.1.2(i))
Before anything is sent to a third-party AI service, the app shows a permission sheet naming Anthropic (Claude) and ElevenLabs and what each receives. "Not now" sends nothing. Agreeing can be undone in Profile > Settings > AI features. To see the sheet: open the AI Search tab and tap one of the sample questions. Voice: tap the microphone in AI Search and speak Arabic or English (no language to choose); ElevenLabs writes down what is said and reads the answers aloud. The permission sheet says so. If ElevenLabs is unavailable, Apple's speech service recognises speech instead.

ACCOUNT DELETION (guideline 5.1.1(v))
Profile > Delete account. It deletes the account, its listings, photos and saved items at once, and revokes Sign in with Apple.

USER-GENERATED CONTENT (guideline 1.2)
On any listing, the ... menu offers "Report this listing" and "Hide this advertiser". Reports reach our moderation queue; the Terms of Use forbid fake, misleading and abusive listings. Support: support@akarat.ai.

LOCATION
Asked only when the location button on a map is tapped, to centre the map; it is not stored or sent.

HOME SERVICES
Requests are arranged by our team by phone; no payment is taken in the app."""

CHECKLIST = [
    ("done", "AI permission sheet before Property AI, voice or translation sends anything; switch in Profile (guideline 5.1.2(i))"),
    ("done", "Every bottom sheet opens above the tab bar (the permission sheet's buttons were hidden behind it)"),
    ("done", "Account deletion in the app, Sign in with Apple, Report and Hide advertiser"),
    ("done", "Privacy policy updated in English and Arabic: AI features, Anthropic, ElevenLabs, Twilio, Apple sign-in, the apps"),
    ("done", "Support page at /en/support and /ar/support"),
    ("done", "Screenshots: 8 in English and 8 in Arabic at 1320 x 2868 (6.9-inch); Apple scales them for smaller iPhones"),
    ("done", "App icon 1024 x 1024, no transparency"),
    ("done", f"App version {VERSION} ({BUILD})"),
    ("todo", "Put the website changes live (merge to main), so the Support and Privacy URLs show the new pages"),
    ("todo", "Create the demo account for App Review and put its email and password in the review notes"),
    ("todo", "Copyright line: your company's legal name"),
    ("todo", "App Review contact: your name, phone and email (App Store Connect asks for them)"),
    ("todo", "Build and upload from the Mac (commands below), then pick the build in App Store Connect"),
    ("todo", "In App Store Connect: paste the text fields, upload the screenshots, answer App Privacy, Age Rating, Content Rights, then Submit for Review"),
]

MAC_STEPS = """cd ~/akarat-ai            # wherever the repo is on the Mac
git pull
cd mobile
flutter pub get
cd ios && pod install && cd ..
flutter build ipa --release --dart-define-from-file=env/production.json
open build/ios/archive/Runner.xcarchive
# In Xcode's Organizer: Distribute App > App Store Connect > Upload."""


def check() -> None:
    for lang, fields in META.items():
        for key, limit in LIMITS.items():
            n = len(fields[key])
            assert n <= limit, f"{lang} {key}: {n} characters, the limit is {limit}"
        kw = fields["keywords"]
        assert ", " not in kw, f"{lang} keywords: no spaces after commas"


def write_text_files() -> None:
    for lang, fields in META.items():
        folder = STORE / "metadata" / lang
        folder.mkdir(parents=True, exist_ok=True)
        for key, value in fields.items():
            (folder / f"{key}.txt").write_text(value + "\n", encoding="utf-8")
    (STORE / "review-notes.txt").write_text(REVIEW_NOTES + "\n", encoding="utf-8")


def data_url(path: pathlib.Path, mime: str) -> str:
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()


def thumb(path: pathlib.Path, width: int = 360) -> str:
    im = Image.open(path).convert("RGB")
    im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=86)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def esc(s: str) -> str:
    return html.escape(s).replace("\n", "<br>")


def field_block(lang: str, key: str) -> str:
    value = META[lang][key]
    limit = LIMITS.get(key)
    count = f"{len(value)} / {limit}" if limit else ""
    rtl = ' dir="rtl" class="v ar"' if lang == "ar" else ' class="v"'
    cls = "field long" if key == "description" else "field"
    return f'<div class="{cls}"><div class="k">{FIELD_TITLES[key]} <span class="n">{count}</span></div><div{rtl}>{esc(value)}</div></div>'


def build_pdf() -> pathlib.Path:
    icon = data_url(STORE / "icon" / "AppIcon-1024.png", "image/png")
    shots = {lang: [(c, thumb(STORE / "screenshots" / lang / f"{f}.png")) for f, c in SCREENSHOT_CAPTIONS] for lang in ("en", "ar")}

    def shot_grid(lang):
        return '<div class="grid">' + "".join(
            f'<figure><img src="{src}"><figcaption>{i + 1:02d}. {esc(c)}</figcaption></figure>' for i, (c, src) in enumerate(shots[lang])
        ) + "</div>"

    def lang_section(lang, heading):
        keys = ["name", "subtitle", "promotional_text", "keywords", "support_url", "marketing_url", "privacy_url", "whats_new", "description"]
        return f'<section class="page"><h2>{heading}</h2>' + "".join(field_block(lang, k) for k in keys) + "</section>"

    rows = lambda pairs: "".join(f"<tr><th>{esc(a)}</th><td>{esc(b)}</td></tr>" for a, b in pairs)
    privacy_rows = "".join(
        f"<tr><td>{esc(c)}</td><td><b>{esc(t)}</b></td><td>{esc(p)}</td><td>{l}</td><td>{tr}</td><td>{esc(n)}</td></tr>"
        for c, t, p, l, tr, n in PRIVACY["collected"]
    )
    checklist = "".join(
        f'<li class="{s}"><span>{"Done" if s == "done" else "To do"}</span>{esc(t)}</li>' for s, t in CHECKLIST
    )
    files = [
        ("icon/AppIcon-1024.png", "The App Store icon (also in the Xcode project)"),
        ("screenshots/en/, screenshots/ar/", "Upload to the 6.9-inch iPhone slot, in this order"),
        ("screenshots/raw/", "The app screens before the headlines (scripts/store/compose.py rebuilds the set)"),
        ("metadata/en/, metadata/ar/", "One .txt per field, ready to paste"),
        ("review-notes.txt", "App Review Information > Notes"),
        ("Akarat-App-Store-Kit.pdf", "This document"),
    ]

    doc = f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><style>
@font-face {{ font-family: Inter; src: url('{data_url(FONTS / "Inter-Regular.ttf", "font/ttf")}'); font-weight: 400; }}
@font-face {{ font-family: Inter; src: url('{data_url(FONTS / "Inter-SemiBold.ttf", "font/ttf")}'); font-weight: 600; }}
@font-face {{ font-family: Plex; src: url('{data_url(FONTS / "IBMPlexSansArabic-Regular.ttf", "font/ttf")}'); font-weight: 400; }}
@page {{ size: A4; margin: 16mm 15mm 18mm; }}
body {{ font: 400 10.5pt/1.5 Inter, sans-serif; color: #17170F; margin: 0; }}
h1 {{ font: 600 30pt/1.1 Inter; margin: 0 0 6mm; letter-spacing: -0.02em; }}
h2 {{ font: 600 17pt/1.2 Inter; margin: 0 0 5mm; padding-bottom: 2mm; border-bottom: 2px solid #C99A3E; }}
h3 {{ font: 600 12pt/1.3 Inter; margin: 6mm 0 2mm; }}
.page {{ break-before: page; }}
.cover {{ display: flex; flex-direction: column; justify-content: center; min-height: 240mm; }}
.cover img {{ width: 42mm; border-radius: 9mm; margin-bottom: 9mm; }}
.muted {{ color: #6B6A62; }}
.field {{ margin: 0 0 4.5mm; break-inside: avoid; }}
.field .k {{ font-weight: 600; font-size: 9pt; text-transform: uppercase; letter-spacing: 0.06em; color: #8B6A2B; margin-bottom: 1mm; }}
.field .n {{ font-weight: 400; color: #9A988F; text-transform: none; letter-spacing: 0; margin-left: 2mm; }}
.field .v {{ background: #F7F4EC; border-radius: 2mm; padding: 2.5mm 3.5mm; white-space: normal; }}
.field.long {{ break-inside: auto; break-before: page; }}
.field.long .v {{ font-size: 9.6pt; line-height: 1.45; }}
.field .v.ar {{ font-family: Plex, sans-serif; font-size: 11.5pt; line-height: 1.8; text-align: right; }}
table {{ width: 100%; border-collapse: collapse; font-size: 9.5pt; margin-bottom: 4mm; }}
th, td {{ text-align: left; vertical-align: top; padding: 1.8mm 2.5mm; border-bottom: 1px solid #E6E1D4; }}
th {{ width: 38%; font-weight: 600; }}
thead td {{ font-weight: 600; background: #F7F4EC; }}
.grid {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 4mm; }}
figure {{ margin: 0; break-inside: avoid; }}
figure img {{ width: 100%; border-radius: 2mm; display: block; }}
figcaption {{ font-size: 8pt; color: #6B6A62; margin-top: 1mm; }}
ul.check {{ list-style: none; padding: 0; margin: 0; }}
ul.check li {{ padding: 2mm 0; border-bottom: 1px solid #E6E1D4; display: flex; gap: 3mm; }}
ul.check li span {{ flex: 0 0 15mm; font-weight: 600; font-size: 8.5pt; text-transform: uppercase; }}
ul.check li.done span {{ color: #2F7A4A; }}
ul.check li.todo span {{ color: #B4232C; }}
pre {{ background: #17170F; color: #F7F2E7; padding: 4mm; border-radius: 2mm; font: 9pt/1.55 ui-monospace, Consolas, monospace; white-space: pre-wrap; }}
.notes {{ background: #F7F4EC; padding: 4mm; border-radius: 2mm; font-size: 9.5pt; white-space: pre-wrap; }}
</style></head><body>

<section class="cover">
  <img src="{icon}">
  <h1>Akarat.ai<br>App Store submission kit</h1>
  <p class="muted">Version {VERSION} ({BUILD}) &middot; {BUNDLE} &middot; iPhone &middot; English and Arabic</p>
  <p class="muted">Everything App Store Connect asks for, in the order it asks: the text for each field in both languages, the screenshots, the App Privacy answers, the age rating, export compliance and the notes for App Review. Each text is also a .txt file in store/app-store/metadata, ready to paste.</p>
</section>

<section class="page"><h2>Checklist</h2><ul class="check">{checklist}</ul>
<h3>Build and upload, on the Mac</h3><pre>{esc(MAC_STEPS)}</pre></section>

<section class="page"><h2>App information</h2><table>{rows(APP_INFO)}</table>
<h3>Icon</h3><img src="{icon}" style="width:30mm;border-radius:6mm"><p class="muted">1024 x 1024 PNG, no transparency: icon/AppIcon-1024.png</p>
<h3>What is in the folder (store/app-store)</h3><table>{rows(files)}</table></section>

{lang_section("en", "English (U.S.)")}
{lang_section("ar", "Arabic")}

<section class="page"><h2>Screenshots: English</h2><p class="muted">6.9-inch iPhone display, 1320 x 2868. Upload in this order; the first three show in search results.</p>{shot_grid("en")}</section>
<section class="page"><h2>Screenshots: Arabic</h2><p class="muted">The same set for the Arabic localization.</p>{shot_grid("ar")}</section>

<section class="page"><h2>App Privacy</h2>
<p><b>Tracking:</b> {esc(PRIVACY["tracking"])}</p>
<h3>Data collected</h3>
<table><thead><tr><td>Category</td><td>Data type</td><td>Purpose</td><td>Linked</td><td>Tracking</td><td>What it is</td></tr></thead>{privacy_rows}</table>
<h3>Not collected</h3><table>{rows(PRIVACY["not_collected"])}</table>
<p><b>Third-party AI services:</b> {esc(PRIVACY["third_parties"])}</p>
<h3>The permission sheet the app shows first (App Review will see it)</h3>
<img src="{thumb(STORE / 'screenshots' / 'raw' / 'en' / 'ai-permission.png', 420)}" style="width:62mm;border-radius:3mm;border:1px solid #E6E1D4"></section>

<section class="page"><h2>Age rating</h2><table>{rows(AGE_RATING)}</table>
<h2 style="margin-top:9mm">Export compliance</h2><table>{rows(EXPORT)}</table>
<h2 style="margin-top:9mm">Content rights</h2><p>{esc(CONTENT_RIGHTS)}</p></section>

<section class="page"><h2>Notes for App Review</h2><div class="notes">{esc(REVIEW_NOTES)}</div>
</section>

</body></html>"""
    out = STORE / "Akarat-App-Store-Kit.pdf"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME)
        tab = browser.new_page()
        tab.set_content(doc)
        tab.evaluate("document.fonts.ready")
        tab.pdf(path=str(out), format="A4", print_background=True, prefer_css_page_size=True)
        browser.close()
    return out


def main() -> None:
    check()
    write_text_files()
    out = build_pdf()
    print(out.relative_to(ROOT), f"{out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
