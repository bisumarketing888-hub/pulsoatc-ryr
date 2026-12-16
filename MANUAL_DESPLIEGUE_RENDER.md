# Manual de Despliegue en Render — PulsoATC · Despacho de Guías (Zoom y MRW)

Paquete **100% independiente y listo para producción** del módulo **Despacho de Guías · Zoom y MRW** (*Powered by Bisuteria888*).
Incluye los 4 apartados completos (**Despacho en Lote**, **Pendientes de Revisión**, **Historial de Guías**, **Configuración**), lectura visual IA con **Gemini Vision**, escucha 24/7 de grupos de WhatsApp mediante **Baileys QR** y almacenamiento persistente.

---

## 1. Requisitos previos (3 minutos)

1. Una cuenta de **GitHub** (para subir el código del paquete).
2. Una cuenta de **Render** (`https://render.com`).
3. Una clave de **Google Gemini API** (`GEMINI_API_KEY`) en Google AI Studio (`https://aistudio.google.com/apikey`).
4. Un número de **WhatsApp** para vincularlo mediante código QR dentro del panel.

---

## 2. Subir el código a un nuevo repositorio de GitHub

1. Descomprime el archivo `PulsoATC_Despacho_Guias_Standalone.zip` en una carpeta nueva de tu PC.
2. Crea un repositorio privado en GitHub (por ejemplo: `despacho-guias-empresa`).
3. Sube todos los archivos de la carpeta descomprimida al repositorio:
   ```bash
   git init
   git add .
   git commit -m "Despacho de Guias Zoom y MRW - version inicial"
   git branch -M main
   git remote add origin https://github.com/TU-USUARIO/despacho-guias-empresa.git
   git push -u origin main
   ```

---

## 3. Configuración exacta en Render (Web Service)

En Render haz clic en **New + → Web Service**, conecta tu repositorio de GitHub y coloca **exactamente** estos valores:

| Campo en Render | Valor exacto a colocar |
| :--- | :--- |
| **Runtime / Language** | `Node` |
| **Branch** | `main` |
| **Root Directory** | *(dejar vacío)* |
| **Build Command** | `npm install && npm run build` |
| **Start Command** | `npm start` |
| **Instance Type** | **Starter (\$7/mes · 512 MB RAM)** *(recomendado para 24/7 sin apagarse)* |
| **Health Check Path** | `/api/health` |

> **Nota sobre `render.yaml`:** El paquete ya incluye un archivo `render.yaml` preconfigurado. Si prefieres, en Render puedes usar **New + → Blueprint** y Render llenará todos los comandos automáticamente.

---

## 4. Disco Persistente (OBLIGATORIO para no perder la sesión de WhatsApp ni el historial)

En tu servicio de Render, ve a la pestaña **Disks → Add Disk**:

| Campo | Valor exacto |
| :--- | :--- |
| **Name** | `guias-data` |
| **Mount Path** | `/var/data` |
| **Size** | `1 GB` (suficiente para miles de guías y la sesión de WhatsApp) |

*(Opcional: si prefieres guardar historial y configuración en Supabase en vez de disco local, también puedes agregar `GUIAS_SUPABASE_URL` y `GUIAS_SUPABASE_KEY`, pero el disco `/var/data` es indispensable para que el QR de WhatsApp no se desconecte al reiniciar).*

---

## 5. Variables de Entorno (Environment Variables en Render)

En Render ve a **Environment → Add Environment Variable** y agrega estas variables:

| Variable | Obligatoria | Ejemplo / Descripción |
| :--- | :---: | :--- |
| `NODE_ENV` | Sí | `production` |
| `DATA_DIR` | Sí | `/var/data` *(debe coincidir exactamente con el Mount Path del Disk)* |
| `GEMINI_API_KEY` | Sí | `AIzaSy...` *(tu clave de Google Gemini para lectura OCR de guías)* |
| `ADMIN_USER` | Sí | `admin` *(usuario de acceso al panel)* |
| `ADMIN_PASSWORD` | Sí | `ClaveSegura2026*` *(contraseña de acceso al panel)* |
| `DISABLE_AUTH` | No | `true` *(solo si deseas entrar sin pantalla de login)* |
| `GUIAS_SUPABASE_URL` | No | URL opcional de Supabase si deseas respaldo en nube |
| `GUIAS_SUPABASE_KEY` | No | Service Role Key opcional de Supabase |

Haz clic en **Save, rebuild, and deploy**. En ~2 minutos verás el estado **Live**.

---

## 6. Primer arranque en la nueva empresa (2 minutos)

1. Abre la URL que te dio Render (ej. `https://tu-empresa-guias.onrender.com`) e inicia sesión con `ADMIN_USER` y `ADMIN_PASSWORD`.
2. Haz clic en **WhatsApp QR** (arriba a la derecha) → **Generar código QR** → escanéalo desde el teléfono de la empresa (*WhatsApp → Dispositivos vinculados → Vincular dispositivo*).
3. Entra a la pestaña **Configuración**:
   - Cambia el **Nombre de la tienda / empresa**.
   - Agrega los **teléfonos del remitente en lista negra** (para que la IA nunca envíe una guía al número de tu propia empresa por error).
   - Edita la **plantilla del mensaje** con las variables `{nombre}`, `{apellido}`, `{courier}`, `{guia}`, `{destino}`.
   - Selecciona tus grupos de WhatsApp (**Grupo ZOOM** y **Grupo MRW**) y activa **Escucha automática de grupos**.
   - Haz clic en **Guardar configuración**.
4. Pulsa el botón verde **Verificar y Ejecutar** en la barra superior para confirmar que Gemini OCR, WhatsApp y los grupos están 100% operativos.

---

## 7. Módulos incluidos en el panel

- **Despacho en Lote:** arrastra hasta 100 fotos de guías Zoom y MRW, revisión con semáforo (**Verde = Listas**, **Amarillo = Revisar**, **Rojo = Bloqueadas**), **Modo Rápido (Analizar 1 → Enviar 1)** con pausa anti-bloqueo y botón de **4 guías de ejemplo** para probar al instante.
- **Pendientes de Revisión:** cola en vivo de guías recibidas en los grupos que requieren confirmación humana antes de enviarse.
- **Historial de Guías:** registro diario con filtro de calendario, búsqueda por cliente/tracking/agencia y reenvío en 1 clic.
- **Configuración:** totalmente modificable para cualquier empresa (plantillas, tiempos de pausa, lista negra y grupos).
- **Firma corporativa:** marca de agua sutil **Powered by Bisuteria888** en el pie de página.

---

## 8. Comandos para probar en tu PC (local)

```bash
npm install
npm run build
npm start
```
Luego abre `http://localhost:3000`.
