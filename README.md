<p align="center"><img src="assets/logo-512.png" width="88" alt="Framehound"></p>

<h1 align="center">Framehound</h1>
<p align="center">Videonun izini kare kare sürer.</p>

Videoları sahnelere ayırıp anahtar kareleri **Yandex**, **Google Lens** ve **Bing**'de tersine arayan bir Chrome eklentisi. Görselleri ve ekran görüntülerini de arayabilir.

## Özellikler

- **Video tarama:** Sayfadaki ya da bilgisayardaki videoyu sahnelere ayırır, her sahneden bir kare seçer.
- **Hızlı arama:** Ekranda o an görünen kareyi tek tıkla arar.
- **Görsel arama:** Herhangi bir görsele sağ tıklayıp arayabilirsin.
- **Ekran görüntüsü:** Sekmenin görüntüsünü alır, istediğin bölgeyi seçip ararsın.
- **Kırp / aynala:** Sadece bir bölgeyi ya da yatay çevrilmiş kareyi aramak için.
- **Toplu açma:** Seçilen kareler tek bir sekme grubunda açılır.

## Kurulum

1. `chrome://extensions` adresine git ve **Developer mode**'u aç.
2. **Load unpacked** deyip bu klasörü seç.

## Kullanım

| Ne | Nasıl |
|---|---|
| Videoyu tara | Popup → *Bu sayfadaki videoyu tara*, videoya sağ tık ya da `Alt+Shift+F` |
| Yerel video | Popup → *Bilgisayardan video aç…* ya da dosyayı sonuç sayfasına sürükle |
| Ekrandaki kare | Popup → *Hızlı arama* |
| Görsel | Görsele sağ tık → *Framehound: görseli ara* |
| Ekran görüntüsü | Popup, sayfaya sağ tık ya da `Alt+Shift+S` |

## Notlar

- Arama motorlarının herkese açık bir API'si yok. Eklenti sitelerin kendi yükleme uçlarını kullanır ve bu uçlar zamanla değişebilir.
- CORS korumalı videolarda kareler ekran görüntüsünden alınır. DRM'li videolardan kare alınamaz.
- Yerel dosyalar hiçbir yere yüklenmez. Motorlara yalnızca aradığın kareler gider.
- `file://` ile açılan videolar için eklenti ayarlarından **Dosya URL'lerine erişime izin ver** seçeneğini açman gerekir.
