# spicybckt

Soukromá párová aplikace: mapa se špendlíky, fotky, komentáře, hodnocení 1–10 pro každého zvlášť, místa „chceme jet“ a záloha.

Aplikace běží zdarma na GitHub Pages, data a fotky jsou v Supabase (zdarma až do 500 MB dat a 1 GB fotek).

---

## 1. Supabase (databáze), zhruba 10 minut

1. Jdi na **supabase.com** a přihlas se přes GitHub („Continue with GitHub“).
2. **New project**: název `spicybckt`, vymysli si heslo k databázi (ulož si ho), region **Central EU (Frankfurt)**. Pak počkej asi 2 minuty, než se projekt vytvoří.
3. Vlevo otevři **SQL Editor** → **New query**. Vlož celý obsah souboru `schema.sql` a klikni na **Run**. Mělo by se objevit „Success“.
4. Vlevo otevři **Project Settings → API** (případně **Data API** / **API Keys**) a zkopíruj si:
   - **Project URL**, která vypadá jako `https://abcd1234.supabase.co`
   - **anon public** klíč, dlouhý text začínající `eyJ…`
5. Oba údaje vlož do souboru `config.js` místo `TVOJE-ADRESA…` a `TVUJ-ANON-KLIC`. Můžeš je taky poslat Claudovi a on je doplní.
6. **Authentication → Sign In / Providers → Email**: vypni **Confirm email**. Nemusíte pak potvrzovat e-mail a rovnou se přihlásíte.

## 2. GitHub Pages (adresa aplikace), zhruba 5 minut

1. Na GitHubu vytvoř nový repozitář `spicybckt`. Musí být **Public**, protože GitHub Pages je zdarma jen pro veřejné repozitáře. Veřejný je ale jen kód aplikace. Vaše data a fotky jsou v Supabase a bez přihlášení je nikdo neuvidí.
2. **Add file → Upload files** a přetáhni tam všechny soubory a složky z této složky (index.html, app.js, styles.css, config.js, manifest.webmanifest, ikony …). Potvrď **Commit changes**.
3. **Settings → Pages**, v části Source vyber **Deploy from a branch**, Branch **main**, složku **/ (root)** a dej **Save**.
4. Asi za minutu bude aplikace na adrese `https://TVOJE-JMENO.github.io/spicybckt/`.

## 3. Do iPhonu

1. Otevři adresu aplikace v **Safari**.
2. Klepni na **Sdílet** (čtvereček se šipkou) → **Přidat na plochu**.
3. Spusť aplikaci z plochy, klepni na **Vytvořit účet** a pak na **Přihlásit se**.
4. Totéž udělá partnerka na svém iPhonu.

## 4. Zabezpečení

- Do aplikace mají přístup **jen první dva účty**, které se zaregistrují (to hlídá databáze). Proto se zaregistrujte hned vy dva a nikoho dalšího k tomu nepouštějte. Kdokoliv další si sice může založit účet, ale uvidí jen hlášku „Tenhle účet nemá přístup“.
- Pro jistotu pak v Supabase v **Authentication → Sign In / Providers** vypni **Allow new users to sign up**.
- Zapni si dvoufázové ověření na GitHubu i na Supabase (v nastavení účtu).
- V aplikaci v záložce **My dva → Nastavit PIN** si každý nastaví 4místný kód. Aplikace ho pak chce při otevření a po návratu, když byla aspoň minutu zavřená. Kdo PIN zapomene, odhlásí se a znovu přihlásí heslem.
- Odkazy na fotky platí jen 15 minut, takže zkopírovaný odkaz brzy přestane fungovat.

---

## Jak se aplikace používá

- **Mapa**: klepni na **+** a pak:
  - klepni do mapy, nebo
  - **Moje poloha** (špendlík tam, kde zrovna stojíš), nebo
  - **Z fotky** (místo podle GPS uložené ve fotce, fotka se rovnou přidá), nebo
  - napiš adresu nebo název místa do vyhledávání.
- **Byli jsme tu** dostane plný karmínový špendlík, **Chceme jet** růžový čárkovaný. U přání stačí dát „Už jsme tu byli ❤“ a místo se přesune do vzpomínek.
- V detailu místa každý klikne na své hodnocení 1–10 (dalším klepnutím na stejné číslo ho zrušíš), přidává fotky a komentáře.
- Změny se mezi telefony synchronizují samy. Puntík vpravo nahoře svítí, když je aplikace připojená.
- **My dva → Stáhnout zálohu** stáhne ZIP se všemi daty i fotkami. Ukládejte si ho třeba jednou za měsíc do Souborů nebo na iCloud Drive.

### Dobré vědět
- **Z fotky**: iPhone někdy při výběru fotky polohu odstraní. Když aplikace polohu nenajde, napíše to a ty pak jen klepneš do mapy (fotka se přidá taky).
- Fotky se před nahráním zmenšují zhruba na 2000 px, aby šetřily místo. Do 1 GB se jich vejde přibližně 2 500.
- Na bezplatném plánu Supabase projekt „usne“, když se týden nepoužívá. Stačí ho pak v Supabase jedním klikem probudit (Restore). Data se tím neztratí.
