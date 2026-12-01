# MANGALA PRIME — GELİŞTİRİCİ AJAN GÖREV PROMPTU v2 (FAZ G: T-29 … T-33)
## Konu: Turnuva 2. Set Hamle Kilitlenmesi Düzeltmesi, Sunucu Senkron Set Geçişi, Yarış Durumu / Yetki Sertleştirmesi, Okul Ağı Rate-Limit Uyarlaması ve Merkezi Loglama Mimarisi

> **Belge Türü:** Doğrudan Geliştirici Yapay Zekâ Ajanına Verilecek Uygulama Promptu ve Mimari Şartname (v2 — Hakem Denetimiyle Güçlendirilmiş Sürüm)
> **Önceki Sürüm:** `docs/tournament-set2-lock-and-logging-prompt.md` (korundu, bu dosya onun eksiklerini kapatan bağlayıcı v2 sürümüdür)
> **Tarih:** 2026-12-01
> **Onay Durumu:** ✅ Tüm Mimari Kararlar (`K-8` … `K-12`) Onaylandı

---

## v2 REVİZYON ÖZETİ (v1 Promptuna Eklenen Kritik Düzeltmeler)

Bu v2 belgesi, orijinal `tournament-set2-lock-and-logging-prompt.md` içindeki tüm kararları (`K-8` … `K-11`) korur ve kod denetiminde tespit edilen şu **7 ek kilitlenme/güvenlik tuzağını** kapatır:
1. **GSAP Sahipsiz Timeline Sızıntısı (`T-32`):** `MangalaBoard.ts` içinde yerel değişkende kalan `gsap.timeline()` nesnelerinin ve `stonesInPits` dizisinden `splice` edilmiş uçan `VisualStone` nesnelerinin `forceSync()` / `destroy()` sırasında tam öldürülmemesi sonucu 1. set animasyonunun 2. set tahtasını ezmesi engellendi (`activeTimelines` + `gsap.killTweensOf(stone)` zorunluluğu).
2. **Dinamik Animasyon Watchdog Süresi (`T-32`):** Sabit `3500ms` watchdog'un 16+ taşlı normal hamleleri (~4.1 sn) havada kesmesini önlemek için taş sayısına duyarlı dinamik üst sınır (`Math.max(3500, steps.length * 220 + 1800)`) tanımlandı.
3. **5 Saniyelik Set Arası Wi-Fi Dalgalanması / F5 Kurtarması (`T-31`):** Sunucudaki 5 sn bekleme penceresinde anlık kopma yaşayan istemcinin WS olayını kaçırıp boşlukta kalmaması için `isPreparingNextSet` durumu ve `GamePage` tarafında 6.5 sn yedek kurtarma (`refreshMyActiveStatus`) eklendi.
4. **Eşzamanlı Hamle (`await` Boşluğu) ve Çift Oyun Sonu Kilidi (`T-30`):** `processMove` içinde `room.board`, `room.currentPlayer` ve `room.seq` güncellemeleri `await prisma.moveHistory.create` çağrısının **öncesine** alındı; oyun bitiş yollarına `room.isFinishing` atomik bellek kilidi eklendi.
5. **Yetkisiz Maç Bitirme (IDOR / AuthZ) ve Sohbet Yetki Kontrolü (`T-30`):** 3. bir öğrencinin `game:abandon` göndererek başka bir masadaki 2. oyuncuyu hükmen mağlup edebilmesi açığı, sohbet odası üyelik kontrolü ve turnuva CSV export sahiplik kontrolü kapatıldı.
6. **Reconnect Sayaç Milisaniye/Saniye Hatası ve `EloService` Bellek Optimizasyonu (`T-30`):** `freezeTurnTimer` sonrası `reconnect_ack` içinde istemciye saniye yerine milisaniye (`42000` → 700 dk) gitmesi düzeltildi; `EloService` içindeki tüm maç geçmişini RAM'e çeken `include` sorgusu `_count` ile değiştirildi; çoklu `onMatchFinished` dinleyicisi ile `LobbyService` oyuncu durumu (`playing → lobby`) sıfırlandı.
7. **Okul Güvenlik Duvarı WebSocket Fallback Desteği (`T-32` / `T-33`):** MEB / okul proxy ağlarında WebSocket Upgrade engeline takılmamak için istemci soketlerine `transports: ['websocket', 'polling']` eklendi.

---

## NASIL KULLANILIR? (İnsan Operatör İçin Not)

Yeni başlatacağınız geliştirici yapay zekâ ajanına aşağıdaki kısa komutu vermeniz yeterlidir:

```text
AGENTS.md kurallarına tam uyarak docs/tournament-set2-lock-and-logging-prompt-v2.md dosyasını baştan sona oku. Dosyadaki onaylı mimari kararlara (K-8..K-12) ve görev sırasına (T-29 -> T-30 -> T-31 -> T-32 -> T-33) harfiyen bağlı kalarak tüm görevleri sırasıyla uygula, birim testlerini yaz ve tüm doğrulama kapılarını (build, lint, test) yeşil yap.
```

---

## BÖLÜM 1 — GELİŞTİRİCİ AJAN İÇİN ZORUNLU ANAYASA VE BAĞLAM

Sen **Mangala Prime** projesinin otonom geliştirici ajanısın. İşe başlamadan önce `AGENTS.md`, `.antigravity/context/current-state.md`, `.antigravity/context/next-task.md` ve ilgili `.antigravity/skills/*.md` dosyalarını okumak zorundasın.

### Kesin Kısıtlar (İhlal Edilemez)
1. **Teknoloji yığını değiştirilemez:** Yeni harici/ağır paket (Winston, Pino, Sentry vb.) kurma. Mevcut NestJS, TypeScript, Socket.IO, Prisma 7, React, Zustand, PixiJS v8 ve GSAP altyapısını kullan.
2. **Sıfır `any`:** Kod tabanında ve testlerde `any` kullanımı kesinlikle yasaktır (`@typescript-eslint/no-explicit-any: error`). Tüm public fonksiyonların dönüş tipleri açıkça yazılacaktır.
3. **Saf Fonksiyon Kuralı:** `shared/engine/mangala-engine.ts`, `backend/src/game/game-engine.service.ts` ve `backend/src/elo/elo.service.ts` içindeki saf hesaplama fonksiyonlarına dış bağımlılık (logger dahil) eklenemez; loglama yalnızca `@Injectable()` servis/gateway/filter katmanlarında yapılır.
4. **Prisma 7 Standardı:** Tüm Prisma sorguları `try/catch` ile sarılmalı, hatalar yutulmadan `AppLoggerService` ile loglanıp standart `{ error: { code, message } }` formatında fırlatılmalıdır. Veritabanı şeması (`prisma/schema.prisma`) bu görev paketinde **değiştirilmeyecektir** (migration yok).
5. **Monkey-patch / geçici yama yasak:** Aşağıda tanımlanan kök nedenlerin tamamı mimari düzeyde çözülecek ve birim testleriyle kanıtlanacaktır.

---

## BÖLÜM 2 — ÇÖZÜLECEK PROBLEMLERİN KÖK NEDEN ÖZETİ

Canlı turnuva sırasında şu hata yaşanmıştır:
> *"1. set tamamlandı, 2. sete geçildi, başlayan oyuncu ilk hamlesini yaptı, sıra 2. oyuncuya geçtiği anda oyun kilitlendi ve 2. oyuncu hamle yapamadı."*

Mimari ve kaynak kod denetiminde tespit edilen kök nedenler:
1. **Frontend `isAnimating` Sonsuz Kilidi, PixiJS Asenkron Yeniden Kurulum Yarışı ve Sahipsiz GSAP Timeline'ları:**
   - 2. sette taraf değişimi (`yourColor: 0 ↔ 1`) yapılır. 1. oyuncu "Hemen 2. Sete Geç" butonuna erken basıp ilk hamlesini yaptığında ve 2. oyuncu odaya bağlandığında `connectGame` önce `board`'u 48 taşa ve `yourColor`'ı `null`'a çeker; ardından gelen `game:reconnect_ack` aynı anda `yourColor: 1` ve 1. hamle sonrası `board`'u (yine 48 taş) yazar.
   - `GamePage.tsx` `prevTotal === nextTotal` (48 === 48) olduğu için `reconnect_ack` paketini canlı hamle sanıp `setIsAnimating(true)` yapar.
   - Aynı render döngüsünde `MangalaReactBoard.tsx`, `[yourColor]` bağımlılığı değiştiği için PixiJS WebGL uygulamasını yıkar (`boardRef.current = null`) ve asenkron `await newApp.init()` başlatır. `useEffect([boardState, lastMove])` ise `if (!boardRef.current) return;` satırında `lastMove` animasyonunu düşürür. `init()` bittiğinde yalnızca `initializeBoard` çağrıldığı için `onAnimationComplete` **asla tetiklenmez** ve `GamePage.tsx` içindeki `isAnimating` sonsuza dek `true` kalarak tüm kuyuları kilitler.
   - Ek olarak `MangalaBoard.ts` içinde `gsap.timeline()` nesneleri sınıf referansında tutulmadığı ve `destroy()` içinde `stone` yerine yalnız `stone.container` tween'leri öldürüldüğü için eski setten kalan timeline callback'leri yeni setin tahtasını ezebilmektedir.
2. **Hamle Çıkarım (Board Diff) Kırılganlığı ve Dinamik Watchdog Eksikliği:**
   - `game:state_update` paketi oynanan kuyuyu (`lastMove`) ve hamle sıra numarasını (`seq`) taşımadığı için istemci dizi farkından kuyu tahmin etmektedir (14+ taşlı tam tur hamlelerde bozulur). Ayrıca animasyon kilidini kurtaracak taş sayısına duyarlı bir watchdog bulunmamaktadır.
3. **Geçici `socketId` Tabanlı Doğrulama, Async Hamle Yarışı ve Yetki Açıkları:**
   - Set geçişinde `connectGame` mevcut `/game` soketini kapatıp yeni soket açmakta; `GameService.validateMove` ise oyuncuyu `userId` yerine `room.playerXSocketId === socketId` üzerinden doğrulamaktadır.
   - `GameService.processMove` içinde `await prisma.moveHistory.create` çağrısı bellek içi `room.board` güncellenmeden önce yapıldığı için ekstra hamle / çift tıklama yarışına açıktır.
   - `GameService.handleAbandon` oyuncunun o maça ait olup olmadığını kontrol etmemekte (3. kişi maçı bitirebilmekte); `freezeTurnTimer` kalan süreyi milisaniye bırakarak reconnect sonrasında istemci sayacını bozmaktadır.
   - 1 saatlik JWT süresi dolduğunda WebSocket bağlantısı sessizce reddedilmekte, otomatik token yenileme yapılmamaktadır.
4. **Okul Ağı (Ortak NAT IP & Firewall) Darboğazı:**
   - Aynı okul IP'sinden bağlanan 30–100 öğrenci IP bazlı HTTP (`ThrottlerGuard`) ve WebSocket (`SlidingWindowLimiter`) limitlerine takılmakta; `transports: ['websocket']` zorlaması WebSocket kesen okul güvenlik duvarlarında bağlantıyı düşürmektedir.
5. **Yan Turnuva ve Lobi Hataları:**
   - `TournamentService.onMatchFinished` 2. seti anında başlatıp 59 sn sayacı oyuncular hâlâ 1. set sonu modalındayken eritmektedir.
   - `GameService.handleDisconnectTimeout` içinde `notifyMatchFinished` çağrılmadığı için 60 sn kopmalarda turnuva masası sonsuza dek `PENDING` kalmaktadır.
   - `EloService.updateEloScores` içinde `match.isFriendly` bloğunda `p1_forfeit` durumunda `winnerId = player1Id` (çekilen oyuncu!) yazılmakta ve tüm maçlar `include` ile RAM'e çekilmektedir.
   - `GameService` tek bir `onMatchFinishedCallback` tuttuğu için `LobbyService` maç bitiminde oyuncu durumunu `'playing'`'den `'lobby'`'ye döndürememektedir.
6. **Kör Çalışma (Loglama Eksikliği):**
   - `HttpExceptionFilter` hataları loglamamakta, servislerdeki `catch {}` blokları hataları sessizce yutmakta ve tarayıcıdaki kilitlenmeleri sunucuya bildiren tanılama kanalı bulunmamaktadır.

---

## BÖLÜM 3 — ONAYLI MİMARİ KARARLAR (BAĞLAYICI)

| Karar ID | Konu | Onaylanan Mimari Karar | Durum |
|----------|------|------------------------|-------|
| **K-8** | Loglama ve Saklama Mimarisi | Veritabanına log tablosu **eklenmeyecek**. Backend'de `backend/src/common/logger/` altında `AppLoggerService` kurularak `stdout/stderr`'e yapılandırılmış JSON basılacak + bellekte son **200** `WARN`/`ERROR` kaydını tutan **Ring Buffer** ile **Admin Paneli → "Sistem Logları"** sekmesinden canlı izlenecek. İstemci anomalileri de bu servise akacak. | ✅ Onaylandı |
| **K-9** | 2. Set Başlama Zamanlaması ve Yedek Kurtarma | 1. set bittiğinde **5 saniyelik bekleme sunucu tarafında** yapılacak; 5. saniye dolduğunda 2. set odası ve 59 sn sayacı oluşturulup her iki oyuncu **aynı anda senkron** olarak 2. sete geçirilecek. Frontend'deki **"⚔️ Hemen 2. Sete Geç" butonu kaldırılacak** ve Wi-Fi dalgalanmasına karşı 6.5. saniyede otomatik durum sorgulama yedeği eklenecek. | ✅ Onaylandı |
| **K-10** | Okul Ağı, Rate-Limit ve Transport Mimarisi | Kimliği doğrulanmış HTTP ve WebSocket işlemlerinde hız sınırlama IP yerine **`userId`** bazlı çalışacak. Handshake ve anonim HTTP isteklerinde `TrustedSchoolIp` (bellek önbellekli) için genişletilmiş limit (10x) uygulanacak. İstemci soketlerinde `['websocket', 'polling']` aktif olacak. | ✅ Onaylandı |
| **K-11** | Yan Turnuva ve Lobi Düzeltmeleri | `EloService` friendly forfeit kazanan hatası + `_count` optimizasyonu, `handleDisconnectTimeout` turnuva bildirimi, çoklu `onMatchFinished` dinleyicisi ile `LobbyService` durum sıfırlaması ve henüz kodlanmamış `KNOCKOUT` seçeneğinin DTO/UI'da engellenmesi zorunlu olarak uygulanacak. | ✅ Onaylandı |
| **K-12** | Güvenlik, Bellek Atomikliği ve Pixi/GSAP Bütünlüğü | `handleAbandon` / chat / CSV export yetki kontrolleri eklenecek; `processMove` bellek güncellemeleri `await` öncesine alınacak (`isFinishing` kilidi dahil); `freezeTurnTimer` saniye birimine sabitlenecek; `MangalaBoard` tüm GSAP timeline ve taş tween'lerini izleyip temizleyecek ve Watchdog taş sayısına göre dinamik çalışacak. | ✅ Onaylandı |

---

## BÖLÜM 4 — UYGULAMA GÖREVLERİ (SIRASIYLA TAMAMLANACAK)

Görevleri **T-29 → T-30 → T-31 → T-32 → T-33** sırasıyla uygula. Her görevin sonunda ilgili birim testlerini çalıştır.

---

### GÖREV 1 (`T-29`): Merkezi Yapılandırılmış Loglama (`AppLoggerService`), İstemci Tanılama Kanalı ve Admin Log Sekmesi

#### 1.1 Ortak Tipler (`shared/types/`)
- `shared/types/api-response.types.ts` (ve `shared/types/index.ts` export'ları) içine ekle:
  - `export type SystemLogLevel = 'INFO' | 'WARN' | 'ERROR';`
  - `export type SystemLogMetadataValue = string | number | boolean | null;`
  - `export interface SystemLogEntry`:
    - `id: string`
    - `timestamp: string` (ISO-8601)
    - `level: SystemLogLevel`
    - `event: string` (örn. `'GAME_MOVE_REJECTED'`, `'WS_AUTH_REJECTED'`, `'CLIENT_DIAGNOSTIC'`)
    - `context: string` (örn. `'GameService'`, `'TournamentService'`, `'Client'`)
    - `message: string`
    - `matchId?: string`
    - `tournamentId?: string`
    - `pairingId?: string`
    - `round?: number`
    - `setNumber?: number`
    - `userId?: string`
    - `socketId?: string`
    - `ip?: string`
    - `errorCode?: string`
    - `metadata?: Record<string, SystemLogMetadataValue>`
    - `stack?: string`
  - `export interface AdminLogsResponse { items: SystemLogEntry[]; totalBuffered: number; }`
  - `MyActiveTournamentStatusResponse` arayüzüne `isPreparingNextSet?: boolean;` opsiyonel alanını ekle.
- `shared/types/socket-events.types.ts` içine istemci tanılama payload tipini ekle:
  - `export interface ClientDiagnosticPayload`:
    - `event: string`
    - `level: 'WARN' | 'ERROR'`
    - `message: string`
    - `matchId?: string | null`
    - `tournamentId?: string | null`
    - `setNumber?: number | null`
    - `yourColor?: number | null`
    - `currentPlayerId?: string | null`
    - `isAnimating?: boolean`
    - `seq?: number | null`
    - `route?: string`
    - `metadata?: Record<string, SystemLogMetadataValue>`

#### 1.2 Backend `AppLoggerService` ve `AppLoggerModule` (`backend/src/common/logger/`)
- `app-logger.service.ts` ve `@Global()` dekoratörlü `app-logger.module.ts` oluştur, `AppModule` içine import et.
- Özellikler:
  - `info(event, message, fields?)`, `warn(event, message, fields?)`, `error(event, message, error?, fields?)` metodları.
  - **Stdout/Stderr Çıktısı:** `NODE_ENV === 'production'` iken `process.stdout.write` / `process.stderr.write` üzerinden tek satır JSON basar (`docker logs` uyumlu). `NODE_ENV === 'development'` iken okunabilir tek satır format basar. `NODE_ENV === 'test'` iken konsol kirliliği yapmaz (ancak Ring Buffer çalışmaya devam eder).
  - **Gizlilik Maskelemesi (Redaction):** `metadata` içinde anahtar adı `password`, `token`, `secret`, `cookie`, `authorization` içeren alanları (büyük/küçük harf duyarsız) `'[REDACTED]'` olarak maskeler.
  - **Bellek Halka Tamponu (Ring Buffer):** Yalnızca `WARN` ve `ERROR` seviyesindeki son **200** kaydı bellekte tutar (201. kayıt geldiğinde en eski kayıt silinir).
  - Sorgulama ve temizleme: `getRecentLogs(options?: { level?: 'WARN' | 'ERROR'; search?: string; limit?: number }): AdminLogsResponse` (en yeniden en eskiye sıralı) ve `clearBuffer(): { cleared: number }`.

#### 1.3 Global Filter'lar ve Sessiz `catch {}` Bloklarının Temizlenmesi
- `main.ts` / `AppModule` içinde `HttpExceptionFilter` ve gateway'lerde `WsExceptionFilter` `AppLoggerService` alacak şekilde bağlansın (`@Optional()` constructor parametresiyle mevcut birim testleriyle geriye dönük uyumlu tut).
- `HttpExceptionFilter`: 5xx hatalarda `logger.error('HTTP_INTERNAL_ERROR', ...)`, 4xx hatalarda (`401`, `403`, `429`, `400`) `logger.warn('HTTP_CLIENT_ERROR', ...)` kaydı düşsün (`ip`, `userId`, `method`, `url`, `errorCode`).
- `WsExceptionFilter`: 5xx/beklenmeyen hatalarda `logger.error('WS_UNHANDLED_ERROR', ...)`, diğerlerinde `logger.warn('WS_EXCEPTION', ...)` kaydı düşsün (`socketId`, `userId`, `namespace`).
- **Aşağıdaki tüm boş `catch {}` ve sessiz red noktalarına `AppLoggerService` ekle:**
  - `GameService`: `notifyMatchFinished` `.catch(...)`, `initializeGame`, `processMove` (`moveHistory.create` hatası — `MOVE_HISTORY_PERSIST_FAILED`), `handleTimeout`, `handleAbandon`, `handleDisconnectTimeout`, `validateMove` reddi (`GAME_MOVE_REJECTED` — `matchId`, `userId`, `socketId`, `pitIndex`, `reason`).
  - `GameGateway`: `ensureAuthenticatedUser` JWT doğrulama hatası (`WS_AUTH_REJECTED`), `connectionLimiter` / `moveLimiter` engeli (`WS_RATE_LIMITED`), DTO validasyon hatası.
  - `TournamentService`: `onMatchFinished` `catch` bloğu (`TOURNAMENT_MATCH_HOOK_ERROR`), `startNextRound`, 2. set geçiş adımları (`TOURNAMENT_SET2_SCHEDULED`, `TOURNAMENT_SET2_STARTED`), `hasActiveTournamentMatch` / `isUserLockedInTournament` / `getMyActiveStatus` DB hataları.
  - `TournamentGateway` ve `LobbyGateway`: JWT / bağlantı reddi ve rate-limit engelleri.

#### 1.4 İstemci Tanılama Ucu ve Admin Paneli "Sistem Logları" Sekmesi
- `GameGateway` içine `@SubscribeMessage('game:client_diagnostic')` ekle (`SlidingWindowLimiter(10, 60_000)` ile sınırla, `ClientDiagnosticDto` ile `class-validator` doğrulaması yap, `AppLoggerService` içine `context: 'Client'` olarak kaydet).
- Soket kopukken de raporlama yapılabilmesi için `AppController` içine kimliği doğrulanmış (`JwtAuthGuard` aktif, `@Public()` **değil**) `@Post('diagnostics/client-log')` endpoint'i ekle (`ClientDiagnosticDto` ile doğrula, kullanıcı başına dakikada 10 istekle sınırla).
- `AdminController` içine `@Get('logs')` (`level`, `search`, `limit` query parametreleriyle) ve `@Delete('logs')` endpoint'lerini ekle (`@Roles('ADMIN')`).
- `AdminPage.tsx` içine **`📋 Sistem Logları`** (`'logs'`) sekmesi ekle:
  - Seviye filtresi (`Tümü`, `WARN`, `ERROR`), arama kutusu (`matchId`, `userId`, `event`, mesaj içinde arama), **Yenile** ve **Logları Temizle** butonları.
  - Tabloda zaman, seviye rozeti, olay kodu (`event`), bağlam (`matchId` / `tournamentId` / `userId`), mesaj ve genişletilebilir detay (`metadata` / `stack`) gösterimi.

---

### GÖREV 2 (`T-30`): Kesin Oyun Durumu (`seq` + `lastMove`), Bellek Atomikliği, Yetki Kontrolleri ve Yan Hata Düzeltmeleri (`K-11` & `K-12`)

#### 2.1 Soket Sözleşmesi Güncellemesi (`shared/types/socket-events.types.ts`)
- Yeni tip ekle:
  ```ts
  export interface LastMoveSummary {
    pitIndex: number;
    stoneCount: number;
    player: Player;
    extraTurn: boolean;
    capturedPits?: number[];
  }
  ```
- `GameStateUpdatePayload` arayüzünü genişlet:
  - `matchId: string`
  - `board: number[]`
  - `nextPlayerId: string`
  - `turnTimeLeft: number`
  - `player1Id: string`
  - `player2Id: string`
  - `seq: number`
  - `lastMove: LastMoveSummary | null`
- `GameReconnectAckPayload` arayüzünü genişlet:
  - Mevcut alanlara ek olarak: `player1Id: string`, `player2Id: string`, `seq: number`
- `GameTournamentNextSetPayload` ve `TournamentMatchAssignedPayload` arayüzlerini genişlet:
  - Mevcut alanlara ek olarak: `player1Id: string`, `player2Id: string`

#### 2.2 `GameRoom`, `GameService` ve `GameGateway` Sertleştirmesi
- `GameRoom` (`backend/src/game/types/game-room.types.ts`) içine `seq: number` (başlangıç `0`), `lastMove: LastMoveSummary | null` (başlangıç `null`) ve `isFinishing?: boolean` (başlangıç `false`) ekle.
- **Çoklu `onMatchFinished` Dinleyici Desteği:**
  - `GameService` içindeki tekil `onMatchFinishedCallback` değişkenini `private readonly matchFinishedListeners: Array<(matchId: string, winnerId?: string) => Promise<void> | void> = []` dizisine çevir (`registerOnMatchFinished` diziye eklesin, `notifyMatchFinished` tüm dinleyicileri ayrı ayrı `Promise.resolve(...).catch(err => logger.error(...))` ile çalıştırsın).
  - `LobbyService.onModuleInit` içinde `gameService.registerOnMatchFinished` kaydı ekleyerek maç bittiğinde her iki oyuncunun `onlineUsers` içindeki `status === 'playing'` durumunu `'lobby'`'ye döndür (ve gerekiyorsa lobiye güncel kullanıcı durumu yayınla).
- **`validateMove` İmza ve Mantık Değişikliği:**
  - `validateMove(userId: string, socketId: string, payload: GameMovePayload)` olarak güncelle.
  - `if (room.isFinishing)` ise `{ valid: false, reason: 'Maç sonlandırılıyor.', currentBoard: room.board }` döndür.
  - Oyuncu yetkisini `socketId` ile **değil**, doğrulanmış **`userId`** (`room.player1Id === userId` → `0`, `room.player2Id === userId` → `1`) ile kontrol et!
  - Eğer oyuncu `userId` olarak odadaysa ancak `room.playerXSocketId !== socketId` ise (yeniden bağlanma yarışı), odadaki `playerXSocketId` değerini güncel `socketId` ile otomatik eşitle ve `clearReconnectTimer(userId)` çağır.
- **`processMove` Atomik Bellek Güncellemesi (Async Yarış Koruması):**
  - `if (room.isFinishing)` kontrolü ekle.
  - Hamle öncesi kuyudaki taş sayısını (`const stoneCount = room.board[payload.pitIndex]`) ve `const movingPlayerIndex = room.currentPlayer` bilgisini al.
  - `this.gameEngine.processMove(...)` çalıştıktan **HEMEN SONRA** (`await this.prisma.moveHistory.create` çağrısından **ÖNCE**!) senkron olarak:
    - `room.board = engineResult.newBoard;`
    - `room.currentPlayer = engineResult.nextPlayer;`
    - `room.seq += 1;`
    - `room.lastMove = { pitIndex: payload.pitIndex, stoneCount, player: movingPlayerIndex, extraTurn: engineResult.extraTurn, capturedPits: engineResult.capturedPits };`
    - Eğer `engineResult.gameOver` ise `room.isFinishing = true;` ata!
  - Ardından `await this.prisma.moveHistory.create(...)` çalıştır (hata olursa `AppLoggerService.error('MOVE_HISTORY_PERSIST_FAILED', ...)` ile logla).
  - `ProcessMoveResult` içinde `seq`, `lastMove`, `player1Id`, `player2Id` döndür.
- **Yetki Kontrolleri (`handleAbandon`, Chat ve Çift Bitiş Kilidi):**
  - `GameService.handleAbandon(matchId, forfeitingPlayerId)`:
    - Eğer `forfeitingPlayerId !== room.player1Id && forfeitingPlayerId !== room.player2Id` ise `BadRequestException({ code: 'INVALID_PLAYER', message: 'Bu maçta oyuncu değilsiniz.' })` fırlat! (Kesinlikle 3. kişinin maçı bitirmesine izin verme.)
  - `handleTimeout`, `handleAbandon` ve `handleDisconnectTimeout` girişinde: `if (!room || room.isFinishing) return; room.isFinishing = true;` senkron kilidi koy ki aynı maç için ELO ve turnuva bildirimi asla iki kez çalışmasın.
  - `GameGateway.handleChatToggle` ve `handleChatMessage`:
    - `ensureAuthenticatedUser` ile `userId` doğrula.
    - Odayı bul (`gameService.getRoom(payload.matchId)`) ve `userId`'nin o odada `player1Id` veya `player2Id` olduğunu doğrula; değilse yoksay ve `logger.warn` düş.
    - `handleChatMessage` içinde her iki oyuncunun sohbet izni açık değilse (`!room.p1ChatEnabled || !room.p2ChatEnabled`) mesajı iletme.
- **Sayaç Birim Düzeltmesi (`freezeTurnTimer` / `resumeTurnTimer`) ve `handleReconnect`:**
  - `freezeTurnTimer`: `room.turnTimeLeft` değerini milisaniye değil **tam saniye** olarak kaydet:
    `room.turnTimeLeft = Math.max(1, Math.ceil((room.turnExpiresAt - Date.now()) / 1000));`
  - `resumeTurnTimer`: `const msLeft = Math.max(100, room.turnTimeLeft * 1000);` olarak sadeleştir. Böylece `game:reconnect_ack` ve `game:state_update` her zaman doğru saniye değerini gönderir.
  - `GameGateway.handleReconnect`: istemciyi yeni `payload.matchId` odasına almadan önce soketin üzerinde kalmış eski maç odalarından (`for (const r of client.rooms) { if (r !== client.id && r !== payload.matchId) await client.leave(r); }`) çıkar. Rakip istemciye gönderilen `game:state_update` paketinde **`lastMove: null`** ve mevcut `room.seq` gönder.
  - `handlePlayerConnect(userId, socketId, preferredMatchId?)` ve `getRoomForUser(userId, preferredMatchId?)`: `preferredMatchId` verilmişse doğrudan o odayı seç.

#### 2.3 Zorunlu Yan Turnuva ve `EloService` Düzeltmeleri (`K-11`)
1. **`EloService.updateEloScores` (`backend/src/elo/elo.service.ts`):**
   - `include: { matchesAsP1: true, matchesAsP2: true }` ile tüm maç satırlarını RAM'e çekmek yerine `_count: { select: { matchesAsP1: true, matchesAsP2: true } }` kullan (`p1._count.matchesAsP1 + p1._count.matchesAsP2`).
   - `if (match.isFriendly)` bloğundaki ters kazanan atamasını düzelt:
     - `result === 'p1_win' || result === 'p2_forfeit'` → `winnerId = player1Id`
     - `result === 'p2_win' || result === 'p1_forfeit'` → `winnerId = player2Id`
     - `result === 'draw'` → `winnerId = null`
2. **`GameService.handleDisconnectTimeout` (`backend/src/game/game.service.ts`):**
   - `finally` bloğunda `this.finishedMatches.set(...)`, `this.cleanUpRoom(matchId)` ve **`this.notifyMatchFinished(matchId, opponentId)`** çağrıldığından emin ol.
3. **Turnuva CSV Yetkisi ve `KNOCKOUT` Koruması:**
   - `TournamentController.exportCsv`: `@Req() req: AuthenticatedRequest` alıp `exportStandingsCsv(id, req.user?.id ?? '', req.user?.role ?? 'STUDENT')` içinde `ensureManagerAccess` kontrolü uygula.
   - `TournamentService.createTournament`: `dto.format === 'KNOCKOUT'` gönderilirse henüz eleme ağacı aktif olmadığı için sessizce İsviçre oynatmak yerine `BadRequestException({ code: 'UNSUPPORTED_FORMAT', message: 'Eleme (Knockout) formatı yakında eklenecektir; lütfen İsviçre (SWISS) formatını seçin.' })` fırlat ve `TournamentPage.tsx` oluşturma formunda yalnız `SWISS` seçeneğini aktif tut.

---

### GÖREV 3 (`T-31`): Sunucu Kontrollü Senkron 2. Set Geçişi ve 6.5 Sn Yedek Kurtarma (`K-9`)

#### 3.1 Backend `TournamentService` Senkron Geçiş Mimarisi
- `TournamentService` (`backend/src/tournament/tournament.service.ts`) `OnModuleDestroy` arayüzünü de implemente etsin ve `private readonly pendingSetTimers = new Map<string, { timer: NodeJS.Timeout; tournamentId: string; player1Id: string; player2Id: string }>()` tutsun (`onModuleDestroy` içinde tüm bekleyen timer'lar temizlensin).
- Sabit / yapılandırılabilir gecikme: `SET_TRANSITION_DELAY_MS = 5_000` (birim testlerde kolay kontrol için metod/sabit üzerinden erişilebilir tasarla).
- 1. set bittiğinde (`onMatchFinished` içinde `tournament.setsPerMatch === 2 && pairing.setNumber === 1 && pairing.player2Id` koşulunda):
  1. Eşzamanlı çift tetiklemeye karşı `if (this.pendingSetTimers.has(pairing.id)) return;` kilidi koy.
  2. `tournamentPairing` kaydını veritabanında hemen `setNumber: 2, p1SetWins, p2SetWins` olarak güncelle ve `broadcastTournamentUpdate` çağır (`logger.info('TOURNAMENT_SET2_SCHEDULED', ...)`).
  3. **Henüz `set2Match` kaydını ve `gameService.initializeGame` odasını OLUŞTURMA!** (Böylece 5 sn bekleme süresince kimsenin hamle süresinden yenmez ve 1. oyuncu erken girip hamle yapamaz.)
  4. `setTimeout(..., SET_TRANSITION_DELAY_MS)` başlat ve `pendingSetTimers.set(pairing.id, { timer, tournamentId: tournament.id, player1Id: pairing.player1Id, player2Id: pairing.player2Id })` kaydet.
  5. **5. saniye dolduğunda** çalışan callback içinde (`try/catch` + `AppLoggerService` ile sarılı):
     - `pendingSetTimers.delete(pairing.id)` yap.
     - Veritabanından güncel `tournamentPairing` ve `tournament` kaydını tekrar oku: eğer bu 5 saniye içinde hakem `overridePairingResult` yaptıysa (`pairing.result !== 'PENDING'`) veya turnuva iptal/bitmişse **2. seti başlatmadan çık**.
     - `set2Match` kaydını oluştur (`player1Id: pairing.player2Id`, `player2Id: pairing.player1Id` — taraf değişimi).
     - `await this.gameService.initializeGame(set2Match.id, pairing.player2Id, pairing.player1Id, { tournamentId: tournament.id, setNumber: 2, setsPerMatch: 2 })` çağır (**59 sn sayaç tam bu anda sıfırdan başlar**).
     - `this.gameService.emitTournamentNextSet({ oldMatchId: matchId, newMatchId: set2Match.id, tournamentId: tournament.id, setNumber: 2, setsPerMatch: 2, player1Id: pairing.player2Id, player2Id: pairing.player1Id })` yayınla.
     - Her iki oyuncuya `/tournament` soketinden `tournament:match_assigned` (`player1Id: pairing.player2Id`, `player2Id: pairing.player1Id` dahil) ve `broadcastTournamentUpdate` yayınla.
- `overridePairingResult` içinde: eğer `this.pendingSetTimers.has(pairingId)` varsa `clearTimeout` ile iptal edip Map'ten sil!
- **`getMyActiveStatus` 5 Saniyelik Boşluk Koruması:**
  - Aktif `Match` bulunamadığında, `pendingSetTimers` değerleri arasında `entry.player1Id === userId || entry.player2Id === userId` olan bir kayıt varsa `isLockedInTournament: true`, `isPreparingNextSet: true` ve `activeSetNumber: 2` döndür ki bu 5 saniye içinde F5 yapan veya durum sorgulayan istemci turnuvadan çıkmış sanmasın.

#### 3.2 Frontend 2. Set Modal, Senkron Geçiş ve 6.5 Sn Kurtarma (`GamePage.tsx`, `game.store.ts`, `tournament.store.ts`)
- **`GamePage.tsx`:**
  - **"⚔️ Hemen 2. Sete Geç" butonunu** ve eski 5 saniyelik `setTimeout(() => connectGame(nextTournamentMatchId), 5000)` `useEffect`'ini **TAMAMEN KALDIR!**
  - 1. set bittiğinde (`isTournamentMatch && tournamentSetsPerMatch === 2 && tournamentSetNumber === 1` iken) oyun sonu modalında bilgi kutusu göster:
    `"⚔️ 2. Set (Taraf Değişimi) 5 saniye içinde tüm oyuncular için aynı anda başlayacak..."`
  - **6.5 Saniyelik Yedek Kurtarma (`Fallback Poll`):** `showGameOverModal && isWaitingForSet2` aktifken `6500ms` süreli bir `setTimeout` kur. Eğer anlık Wi-Fi kopması nedeniyle 5. saniyedeki WS olayı kaçırılmışsa ve 6.5. saniyede hâlâ 1. set modalındaysak `useTournamentStore.getState().refreshMyActiveStatus()` çağırıp dönen yeni `activeMatchId` varsa `enterActiveMatch()` ile oyuncuyu otomatik olarak 2. sete sok!
- **`game.store.ts` ve `tournament.store.ts`:**
  - Sunucudan 5. saniyede `game:tournament_next_set` **veya** (`setNumber === 2` olan) `tournament:match_assigned` geldiği anda:
    - Oyuncuyu bekletmeden doğrudan `connectGame(newMatchId)` çağrısı ile **her iki oyuncuyu aynı anda** 2. sete geçir (`matchId === newMatchId` idempotency kontrolüyle çift tetiklemeyi önle, `yourColor` değerini `player1Id`/`player2Id` üzerinden anında ata, `tournamentSetNumber: 2` yap ve `#/game` rotasında tut).

---

### GÖREV 4 (`T-32`): Kalıcı `/game` Soketi, Transport Fallback, WS JWT Yenileme, Kesintisiz PixiJS Perspektifi ve Dinamik Watchdog

#### 4.1 Kalıcı Soket, Transport Fallback ve Otomatik JWT Refresh (`game.store.ts`, `lobby.store.ts`, `tournament.store.ts`)
- **Okul Güvenlik Duvarı Transport Desteği:** `game.store.ts`, `lobby.store.ts` ve `tournament.store.ts` içindeki tüm `io(...)` çağrılarında `transports: ['websocket']` yerine **`transports: ['websocket', 'polling']`** kullan!
- **Soket Yeniden Kullanımı (`game.store.ts`):** `connectGame(matchId)` çağrıldığında `state.socket` zaten mevcut ve `state.socket.connected` ise **soketi `disconnect()` ETME!** State'i yeni `matchId` için sıfırla (`serverSeq: 0`, `lastMoveInfo: null`, `gameOverDetails: null`, `board: createInitialBoard()`) ve mevcut soket üzerinden `state.socket.emit('game:reconnect', { matchId })` gönder.
- **WebSocket JWT Yenileme:** Soket `connect_error` aldığında veya sunucu bağlantıyı kestiğinde, sonsuz döngüye girmeyen tek seferlik korumayla `useAuthStore.getState().restoreSession()` çağır; yeni `accessToken` alınırsa `socket.auth = { token: refreshedToken }` güncelleyip yeniden bağlan. Başarısız olursa istemci tanı logu (`POST /diagnostics/client-log`) gönder.
- **Deterministik `yourColor` ve `seq` Takibi:**
  - `GameState` içine `serverSeq: number` ekle (başlangıç `0`).
  - `player1Id` ve `player2Id` gelen her olayda (`game:state_update`, `game:reconnect_ack`, `game:tournament_next_set`, `tournament:match_assigned`) `const userId = useAuthStore.getState().user?.id;` ile `yourColor = userId === player1Id ? 0 : userId === player2Id ? 1 : currentState.yourColor` olarak deterministik hesapla; maç/set geçişlerinde bilinen `yourColor`'ı `null`'a düşürme!
  - `game:state_update` geldiğinde: eğer `payload.matchId !== get().matchId` ise yoksay. Eğer `payload.seq > currentState.serverSeq` ve `payload.lastMove` varsa `lastMoveInfo` alanını sunucudan gelen kesin `payload.lastMove` + `nextBoard: payload.board` + `seq: payload.seq` ile güncelle! `game:reconnect_ack` geldiğinde ise `serverSeq: payload.seq` ve **`lastMoveInfo: null`** ata (böylece `reconnect_ack` hiçbir zaman animasyon tetiklemez).

#### 4.2 `GamePage.tsx` Kuyu Tahmininin Silinmesi ve Dinamik Animasyon Watchdog
- **`GamePage.tsx`:**
  - `useGameStore.subscribe` içindeki `p1PitsLosing` / `p2PitsLosing` dizi farkından kuyu tahmin etme kodunu **TAMAMEN SİL!**
  - Artık hem Online hem Yerel PvP hem Bot modları **tek bir birleşik mekanizma** kullanacak:
    - Eğer `nextState.matchId !== prevState.matchId` veya `nextState.lastMoveInfo === null` (ör. `reconnect_ack`, yeni set başlangıcı, rövanş sıfırlaması) ise: **`setIsAnimating(false)`** ve `setBoardData({ board: nextState.board, lastMove: null })` yap!
    - Yalnızca `nextState.lastMoveInfo !== null && nextState.lastMoveInfo.seq !== prevState.lastMoveInfo?.seq` olduğunda `calculateAnimationSteps(nextState.lastMoveInfo.pitIndex, nextState.lastMoveInfo.stoneCount)` ile `steps` üret; `steps.length === 0` ise `setIsAnimating(false)` yap, aksi halde `setIsAnimating(true)` ve `setBoardData({ board: nextState.board, lastMove: { startPit, steps, nextState: nextState.board } })` ata.
  - **Dinamik Animasyon Watchdog (Uzun Hamle Korumalı):**
    - `isAnimating === true` olduğunda süreyi sabit `3500ms` **değil**, aktif hamlenin adım sayısına göre dinamik hesapla:
      `const stepCount = boardData.lastMove?.steps.length ?? 0;`
      `const watchdogMs = Math.max(3500, stepCount * 220 + 1800);`
      (Böylece 16–20 taşlı normal uzun hamleler havada kesilmez, ancak gerçekten asılı kalan kilitler kesin olarak çözülür.)
    - `watchdogMs` dolduğunda `isAnimating` hâlâ `true` ise:
      1. `MangalaReactBoard` üzerinden `forceSync(useGameStore.getState().board)` çalıştır,
      2. `setIsAnimating(false)` ve `setBoardData({ board: useGameStore.getState().board, lastMove: null })` çağırarak kuyuları anında aç,
      3. Sunucuya `game:client_diagnostic` (`event: 'ANIMATION_WATCHDOG_TIMEOUT'`, `level: 'WARN'`) gönder!

#### 4.3 PixiJS Kesintisiz Perspektif Değişimi ve Eksiksiz GSAP Timeline Temizliği (`MangalaBoard.ts` & `MangalaReactBoard.tsx`)
- **`MangalaBoard.ts`:**
  - Sınıf üzerinde **`private readonly activeTimelines = new Set<gsap.core.Timeline>()`** ve **`private readonly allVisualStones = new Set<VisualStone>()`** tut!
  - Oluşturulan her `VisualStone` nesnesini `allVisualStones` içine ekle (ve taş yok edilirken çıkar). `runSowingAnimation` ve `animateCaptureOrSettle` içinde oluşturulan her `gsap.timeline()` nesnesini `activeTimelines.add(tl)` ile kaydet (tamamlandığında `activeTimelines.delete(tl)`).
  - `private killAllActiveAnimations(): void` yardımcı metodu yaz:
    1. `activeTimelines` içindeki tüm timeline'lara `.kill()` uygula ve Set'i temizle (böylece 1. setten kalan `tl.add` callback'leri 2. sette asla ateşlenemez!),
    2. `allVisualStones` içindeki her `stone` için **hem `gsap.killTweensOf(stone)` hem `gsap.killTweensOf(stone.container)`** çağır!
  - `public forceSync(targetBoard: number[]): void` metodu ekle: `this.killAllActiveAnimations()`, `this.pendingAnimations = []`, `this.isAnimating = false` yap ve `this.initializeBoard(targetBoard)` çağır.
  - `destroy()` içinde de `this.killAllActiveAnimations()` çağır.
  - `public setPerspective(newPerspective: number): void` metodu ekle: `if (this.perspective === newPerspective || this.isDestroyed) return;` kontrolünden sonra `this.killAllActiveAnimations()`, `this.pendingAnimations = []`, `this.isAnimating = false`, `this.perspective = newPerspective;` atayıp layout/kuyu koordinatlarını ve mevcut tahta taşlarını WebGL uygulamasını yıkmadan senkron güncelle.
  - `updateBoardState(nextBoard, moveDetails?)`: eğer `this.isAnimating === true` iken `!moveDetails` (tam senkronizasyon) gelirse sessizce dönmek yerine `this.forceSync(nextBoard)` çalıştırıp `onAnimationComplete` tetikle!
- **`MangalaReactBoard.tsx`:**
  - PixiJS `Application` oluşturan `useEffect`'in bağımlılık dizisinden `yourColor`'ı çıkar (`[]` — yalnızca mount/unmount'ta çalışsın!).
  - `yourColor` değişimini ayrı bir `useEffect` içinde `boardRef.current?.setPerspective(yourColor ?? 0); boardRef.current?.setPlayerInfo(p1Info, p2Info);` ile senkron yönet.
  - `latestPropsRef` tutarak `await newApp.init()` bittiği anda bayat closure değerlerini değil, `latestPropsRef.current` üzerindeki en güncel `yourColor`, `boardState`, `isMyTurn`, `clickablePits`, `lastMove` değerlerini uygula; `init()` bittiğinde `latestPropsRef.current.lastMove` doluysa animasyonu başlat ya da `initializeBoard` sonrası `onAnimationCompleteRef.current?.()` çağırarak `GamePage` kilidinin asla açık kalmamasını garanti et!

---

### GÖREV 5 (`T-33`): Kullanıcı (`userId`) Bazlı Rate-Limiting, Okul Ağı (`TrustedSchoolIp`) Önbelleği ve Son Doğrulama (`K-10`)

#### 5.1 Okul IP Önbelleği (`TrustedSchoolIp` Cache)
- Her HTTP/WS isteğinde veritabanına sorgu atmamak için `AdminService` (veya ortak `SchoolIpCacheService`) içinde aktif `TrustedSchoolIp` adreslerini `Set<string>` olarak **60 saniye TTL** ile bellekte önbellekle; Admin yeni okul IP'si eklediğinde, güncellediğinde veya sildiğinde önbelleği anında geçersiz kıl (`invalidate()`).

#### 5.2 HTTP Rate Limiting (`UserOrIpThrottlerGuard`)
- `backend/src/common/guards/user-or-ip-throttler.guard.ts` oluştur (`extends ThrottlerGuard`):
  - **Guard Sırası Güvenliği:** `getTracker(req)` içinde önce `req.user?.id` var mı bak; eğer `ThrottlerGuard` `JwtAuthGuard`'dan önce çalıştığı için `req.user` henüz boşsa `Authorization: Bearer <token>` başlığını `JwtService` ile güvenli şekilde doğrulayıp `sub` alanından `user:${sub}` anahtarını üret (böylece guard kayıt sırasından %100 bağımsız ve güvenli çalışır!).
  - Kimliği doğrulanmış kullanıcılar için tracker anahtarı: `user:${userId}` (aynı okul IP'sindeki 50 öğrencinin her biri bağımsız `600/dk` kotasına sahip olur).
  - Anonim istekler (`/auth/login`, `/auth/register`, `/auth/refresh`) için tracker anahtarı: `ip:${clientIp}`. Ancak `clientIp` aktif `TrustedSchoolIp` önbelleğindeyse limit eşiğini **10 kat** (`6000/dk`) uygula.

#### 5.3 WebSocket Bağlantı ve Mesaj Rate Limiting
- `GameGateway`, `LobbyGateway` ve `TournamentGateway`:
  - Handshake aşamasında `extractClientIp(client)` aktif `TrustedSchoolIp` önbelleğindeyse genişletilmiş `schoolConnectionLimiter` (dakikada `1200` bağlantı) kullan; standart IP'ler için `120/dk` korunsun.
  - Limit aşıldığında `AppLoggerService.warn('WS_CONNECTION_RATE_LIMITED', ...)` kaydı düş ve bağlantıyı kapat.
  - Doğrulanmış kullanıcıların tüm olay limitörleri (`moveLimiter`, `chatLimiter`, `rematchLimiter`, `diagnosticLimiter`) `userId` anahtarıyla çalışsın.

#### 5.4 Doküman Güncellemesi ve Son Doğrulama Kapıları
1. `docs/spec.md` Bölüm 7, 13 ve 17'yi yeni `backend/src/common/logger/` yapısı, güncellenen WebSocket payload alanları (`seq`, `lastMove`, `player1Id`, `player2Id`) ve `UserOrIpThrottlerGuard` mimarisiyle senkronize et.
2. Aşağıdaki birim testlerinin eksiksiz yazıldığını ve geçtiğini doğrula:
   - `app-logger.service.spec.ts`: Ring buffer 200 kayıt sınırı, hassas alan maskeleme (`[REDACTED]`), seviye/arama filtreleme.
   - `elo.service.spec.ts`: `isFriendly = true` (turnuva) maçında `p1_forfeit` → `winnerId = player2Id` ve `p2_forfeit` → `winnerId = player1Id` doğrulaması + `_count` sorgu uyumu.
   - `game.service.spec.ts` & `game.gateway.spec.ts`: `userId` tabanlı `validateMove`, `processMove` içinde `await` öncesi bellek/seq güncellemesi, `handleAbandon` içinde 3. kişi yetki reddi (`INVALID_PLAYER`), `freezeTurnTimer` saniye birimi doğruluğu, `handleDisconnectTimeout` sonunda `notifyMatchFinished` tetiklenmesi ve `handleReconnect` sırasında rakibe `lastMove: null` gitmesi.
   - `tournament.service.spec.ts`: 1. set bitiminde 5 sn sunucu gecikmesi (fake timers ile), 5 sn dolmadan 2. setin başlamaması, 5 sn penceresinde `getMyActiveStatus` içinde `isPreparingNextSet: true` dönmesi, 5 sn sonunda P1↔P2 yer değiştirmiş 2. setin başlaması, 5 sn içinde hakem `overridePairingResult` yaparsa 2. setin iptal edilmesi ve `KNOCKOUT` formatının reddedilmesi.
   - `user-or-ip-throttler.guard.spec.ts`: Aynı IP'deki iki farklı `userId` için ayrı tracker üretilmesi ve `TrustedSchoolIp` için 10x limit davranışı.
   - Frontend testleri (`game.store.spec.ts`, `GamePage.spec.tsx`): Set 1 → Set 2 geçişinde soketin koparılmadan yeniden kullanılması, `reconnect_ack` paketinin `isAnimating` kilidi açmaması, `seq` artışıyla animasyon tetiklenmesi ve dinamik Watchdog'un takılı `isAnimating` kilidini otomatik çözmesi.
3. Çalışma dizininde sırasıyla şu komutları çalıştır ve **sıfır hata** olduğundan emin ol:
   ```bash
   npm run build -w shared
   npm run lint
   npm run test
   npm run build
   ```
4. `AGENTS.md` Oturum Sonu Ritüelini (`docs/session-log.md`, `.antigravity/context/current-state.md`, `.antigravity/context/next-task.md` güncellemeleri ve git deposu aktifse feature branch commit/PR adımları) uygula.
