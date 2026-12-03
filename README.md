# Syötearkisto

Yksityinen ChatGPT Sites -sovellus RSS- ja Atom-syötteiden seurantaan.
Sivusto ja MCP käyttävät samaa Sitesin DB-nimistä D1-tietokantaa.

Syötteen suora osoite pitää antaa julkisena HTTPS-osoitteena. Syötteen
julkaisusta tallennetaan otsikko, aikaleima, lähdelinkki ja syötteen mukana
saatava teksti. Samalla tunnisteella uusi julkaisuversio päivittää
lähdetiedot. Yhteenveto tallennetaan erilliseen kenttään. Arkisto säilyy,
kun syötteen nouto keskeytetään.

MCP:n artikkelipolku on `search_articles`, `get_article` ja
`save_article_summary`. Jos yhteenvetoa muokataan aiemman version perusteella,
välitä lukuvastauksen `summary_revision` parametrina `expected_revision`.

Ajastettu nouto käyttää samaan yksityiseen Sites-sivustoon linkitettyä tehtävää.
Tehtävä hakee nykyisen palvelukäyttöavaimen Sitesin tiedoista ja tekee
`POST /api/refresh` -kutsun JSON-rungolla `{"after":0}`. Vastauksen
`next_after` on seuraavan pyynnön `after`. Nouto on valmis, kun arvo on
`null`. Syötekohtaiset virheet palautuvat `processed`-listassa ja näkyvät
käyttöliittymässä. Uusi kierros voi jatkaa normaalisti edellisen virheistä.

Paikalliset tarkistukset ajetaan Node.js 24:llä.

```sh
npm ci
npm run build
npm test
```
