"""App Store screenshots: a headline over each app screen, in English and Arabic.

    python scripts/store/compose.py

Reads the raw captures in store/app-store/screenshots/raw/{en,ar}/ and writes
1320x2868 PNGs (iPhone 6.9", the size App Store Connect asks for first) to
store/app-store/screenshots/{en,ar}/. Each is an HTML page rendered by Chrome,
which shapes Arabic properly and uses the app's own fonts.

The raw captures were taken from the app running at the iPhone 16 Pro Max's
screen size (1320x2868 px, 440 points wide), so the layouts are the iPhone's.
The phone's status bar and home bar are cropped away.
"""

import base64
import pathlib
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
STORE = ROOT / "store" / "app-store"
FONTS = ROOT / "mobile" / "assets" / "fonts"
CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe"

W, H = 1320, 2868
TOP_CROP, BOTTOM_CROP = 150, 110  # status bar, home bar

# Order is the order on the App Store: the first three are what most people see.
SHOTS = [
    ("ai", {
        "en": ("Find your next home with AI", "Ask Property AI in plain words. It searches every listing and answers with the ones that fit."),
        "ar": ("ابحث عن بيتك القادم بالذكاء الاصطناعي", "اسأل مستشار العقارات بكلماتك. يبحث في كل الإعلانات ويجيبك بما يناسبك."),
    }),
    ("map", {
        "en": ("Every home on the map, with its price", "Zoom in on any area of Jordan and compare prices at a glance."),
        "ar": ("كل البيوت على الخريطة بأسعارها", "كبّر على أي منطقة في الأردن وقارن الأسعار بنظرة."),
    }),
    ("listing", {
        "en": ("See every detail before you visit", "Photos, size, rooms, facilities and location, in one place."),
        "ar": ("شاهد كل التفاصيل قبل الزيارة", "الصور والمساحة والغرف والمرافق والموقع، في مكان واحد."),
    }),
    ("voice", {
        "en": ("Just ask, out loud", "Talk to Property AI in Arabic or English and hear the answer."),
        "ar": ("اسأل بصوتك", "تحدّث مع مستشار العقارات بالعربية أو الإنجليزية واسمع الجواب."),
    }),
    ("payment", {
        "en": ("Know your monthly payment", "Change the down payment, rate and term to see what a home really costs."),
        "ar": ("اعرف قسطك الشهري", "غيّر الدفعة الأولى والفائدة والمدة لتعرف الكلفة الحقيقية."),
    }),
    ("compare", {
        "en": ("Compare homes side by side", "Price per m², rooms, area and more, with the best of each marked."),
        "ar": ("قارن بين البيوت جنباً إلى جنب", "السعر للمتر والغرف والمساحة وغيرها، مع تمييز الأفضل."),
    }),
    ("home", {
        "en": ("Homes for sale and rent across Jordan", "Apartments, villas, houses and daily rentals, from Amman to Aqaba."),
        "ar": ("بيوت للبيع والإيجار في كل الأردن", "شقق وفلل وبيوت وإيجار يومي، من عمّان إلى العقبة."),
    }),
    ("services", {
        "en": ("Moving, cleaning, repairs, arranged", "Tell us what needs doing. Our team calls you, and nothing is booked until you agree."),
        "ar": ("نقل وتنظيف وصيانة، نرتّبها لك", "أخبرنا بما تحتاجه. يتصل بك فريقنا، ولا يُحجز شيء قبل موافقتك."),
    }),
]


def data_url(path: pathlib.Path, mime: str) -> str:
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()


def page(lang: str, title: str, sub: str, shot: pathlib.Path) -> str:
    rtl = lang == "ar"
    font = "Plex" if rtl else "Inter"
    head_font = "Plex" if rtl else "InterDisplay"
    phone_w = 1040
    shown_h = H - TOP_CROP - BOTTOM_CROP
    scale = phone_w / W
    return f"""<!DOCTYPE html><html lang="{lang}" dir="{'rtl' if rtl else 'ltr'}"><head><meta charset="utf-8"><style>
@font-face {{ font-family: Inter; src: url('{data_url(FONTS / "Inter-Medium.ttf", "font/ttf")}'); font-weight: 500; }}
@font-face {{ font-family: InterDisplay; src: url('{data_url(FONTS / "InterDisplay-Bold.ttf", "font/ttf")}'); font-weight: 700; }}
@font-face {{ font-family: Plex; src: url('{data_url(FONTS / "IBMPlexSansArabic-Medium.ttf", "font/ttf")}'); font-weight: 500; }}
@font-face {{ font-family: Plex; src: url('{data_url(FONTS / "IBMPlexSansArabic-Bold.ttf", "font/ttf")}'); font-weight: 700; }}
h1, p {{ text-wrap: balance; }}
html, body {{ margin: 0; width: {W}px; height: {H}px; overflow: hidden; }}
body {{
  background:
    radial-gradient(1200px 900px at 50% 1500px, rgba(201,154,62,0.22), transparent 70%),
    linear-gradient(180deg, #1B1A15 0%, #0F0E0B 100%);
  color: #F7F2E7; font-family: {font}, sans-serif; position: relative;
}}
.kicker {{ position: absolute; top: 150px; left: 110px; right: 110px; text-align: center;
  font: 500 34px/1 {font}, sans-serif; letter-spacing: {'0' if rtl else '0.32em'}; color: #C99A3E; }}
h1 {{ position: absolute; top: 225px; left: 90px; right: 90px; margin: 0; text-align: center;
  font: 700 {'98px/1.28' if rtl else '100px/1.06'} {head_font}, sans-serif; letter-spacing: {'0' if rtl else '-0.025em'}; }}
p {{ position: absolute; top: {'505px' if rtl else '480px'}; left: 140px; right: 140px; margin: 0; text-align: center;
  font: 500 {'42px/1.55' if rtl else '42px/1.4'} {font}, sans-serif; color: rgba(247,242,231,0.72); }}
.phone {{ position: absolute; left: {(W - phone_w) // 2 - 16}px; top: 700px; width: {phone_w}px;
  padding: 16px; border-radius: 92px; background: #2B2A25;
  box-shadow: 0 40px 120px rgba(0,0,0,0.55), inset 0 0 0 2px rgba(255,255,255,0.08); }}
.screen {{ width: {phone_w}px; height: {round(shown_h * scale)}px; border-radius: 76px; overflow: hidden; background: #fff; }}
.screen img {{ display: block; width: {phone_w}px; margin-top: -{round(TOP_CROP * scale)}px; }}
</style></head><body>
<div class="kicker">{'أكارات' if rtl else 'AKARAT.AI'}</div>
<h1>{title}</h1>
<p>{sub}</p>
<div class="phone"><div class="screen"><img src="{data_url(shot, 'image/png')}"></div></div>
</body></html>"""


def main() -> None:
    only = set(sys.argv[1:])
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME)
        tab = browser.new_page(viewport={"width": W, "height": H}, device_scale_factor=1)
        for i, (name, copy) in enumerate(SHOTS, start=1):
            for lang, (title, sub) in copy.items():
                if only and name not in only:
                    continue
                raw = STORE / "screenshots" / "raw" / lang / f"{name}.png"
                out = STORE / "screenshots" / lang / f"{i:02d}-{name}.png"
                tab.set_content(page(lang, title, sub, raw))
                tab.evaluate("document.fonts.ready")
                tab.screenshot(path=str(out), full_page=False, omit_background=False)
                print(out.relative_to(ROOT))
        browser.close()


if __name__ == "__main__":
    main()
