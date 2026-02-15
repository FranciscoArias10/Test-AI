import express from "express";
import multer from "multer";
import fs from "fs";
import mammoth from "mammoth";
import Groq from "groq-sdk";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import { createClient } from '@supabase/supabase-js';
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ============================================
// CONFIGURACIÓN DE MULTER (15MB límite)
// ============================================
const upload = multer({ 
  dest: "uploads/",
  limits: {
    fileSize: 15 * 1024 * 1024 // 15MB límite
  }
});

// ============================================
// SUPABASE CLIENT
// ============================================
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

console.log('✅ Supabase configurado:', process.env.SUPABASE_URL);

// ============================================
// MIDDLEWARE
// ============================================
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Middleware de manejo de errores de Multer
app.use((error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ 
        error: 'El archivo es demasiado grande. Máximo permitido: 15MB' 
      });
    }
  }
  next(error);
});

// ============================================
// EXTRACTOR DE PDF
// ============================================
async function extraerTextoPDF(filePath) {
  try {
    console.log("📄 Leyendo PDF...");
    const data = new Uint8Array(fs.readFileSync(filePath));
    
    const loadingTask = pdfjsLib.getDocument({
      data: data,
      useSystemFonts: true,
      standardFontDataUrl: null
    });
    
    const pdf = await loadingTask.promise;
    console.log(`📑 PDF tiene ${pdf.numPages} páginas`);
    
    let textoCompleto = "";
    
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      const pageText = textContent.items.map(item => item.str).join(" ");
      textoCompleto += pageText + "\n\n";
    }
    
    return textoCompleto.trim();
  } catch (error) {
    console.error("❌ Error extrayendo texto del PDF:", error.message);
    throw new Error("No se pudo leer el PDF: " + error.message);
  }
}

// ============================================
// SANITIZAR NOMBRE DE ARCHIVO
// ============================================
function sanitizarNombreArchivo(nombre) {
  // Remover caracteres especiales y espacios
  return nombre
    .normalize('NFD') // Normalizar caracteres Unicode
    .replace(/[\u0300-\u036f]/g, '') // Remover acentos
    .replace(/[^a-zA-Z0-9._-]/g, '_') // Reemplazar caracteres no permitidos con _
    .replace(/_{2,}/g, '_') // Reemplazar múltiples _ con uno solo
    .toLowerCase(); // Convertir a minúsculas
}

// ============================================
// SUBIR ARCHIVO A SUPABASE
// ============================================
async function subirArchivoASupabase(userId, filePath, nombreArchivo) {
  try {
    const fileBuffer = fs.readFileSync(filePath);
    const timestamp = Date.now();
    
    // Sanitizar el nombre del archivo
    const nombreSanitizado = sanitizarNombreArchivo(nombreArchivo);
    const rutaStorage = `${userId}/${timestamp}_${nombreSanitizado}`;

    console.log('📁 Nombre original:', nombreArchivo);
    console.log('📁 Nombre sanitizado:', nombreSanitizado);
    console.log('📁 Ruta completa:', rutaStorage);

    const { data, error } = await supabase.storage
      .from('archivos-quiz')
      .upload(rutaStorage, fileBuffer, {
        upsert: false
      });

    if (error) throw error;

    console.log('✅ Archivo subido a Supabase:', data.path);

    return { ruta: data.path };
  } catch (error) {
    console.error('Error subiendo a Supabase:', error);
    throw error;
  }
}

async function eliminarArchivoDeSupabase(rutaStorage) {
  try {
    const { error } = await supabase.storage
      .from('archivos-quiz')
      .remove([rutaStorage]);

    if (error) throw error;
    console.log('✅ Archivo eliminado de Supabase:', rutaStorage);
  } catch (error) {
    console.error('Error eliminando de Supabase:', error);
  }
}

// ============================================
// GUARDAR ARCHIVO Y PREGUNTAS EN BD
// ============================================
async function guardarArchivoEnBD(userId, nombreOriginal, rutaStorage, preguntas) {
  try {
    // Insertar archivo
    const { data: archivo, error: errorArchivo } = await supabase
      .from('archivos')
      .insert({
        user_id: userId,
        nombre_original: nombreOriginal,
        ruta_storage: rutaStorage,
        veces_usado: 0
      })
      .select()
      .single();

    if (errorArchivo) throw errorArchivo;

    // Guardar preguntas en caché
    const { error: errorCache } = await supabase
      .from('preguntas_cache')
      .insert({
        archivo_id: archivo.id,
        preguntas: preguntas
      });

    if (errorCache) throw errorCache;

    console.log('✅ Archivo guardado en BD:', archivo.id);
    return archivo.id;

  } catch (error) {
    console.error('Error guardando en BD:', error);
    throw error;
  }
}

// ============================================
// RUTA: UPLOAD CON AUTENTICACIÓN Y GUARDADO
// ============================================
app.post("/upload", upload.single("file"), async (req, res) => {
  let filePath = null;

  try {
    if (!req.file) {
      return res.status(400).json({ error: "No se recibió archivo" });
    }

    // Verificar tamaño del archivo
    const sizeMB = req.file.size / (1024 * 1024);
    if (sizeMB > 15) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ 
        error: "El archivo es demasiado grande. Máximo permitido: 15MB" 
      });
    }

    // Obtener userId del body
    const userId = req.body.userId;
    console.log('📝 UserId recibido:', userId);
    
    if (!userId) {
      fs.unlinkSync(req.file.path);
      return res.status(401).json({ error: "Usuario no autenticado. Por favor inicia sesión." });
    }

    console.log("\n📤 Nuevo documento de usuario:", userId);
    const numPreguntas = Math.min(parseInt(req.body.numPreguntas) || 10, 50);
    filePath = req.file.path;
    let texto = "";

    // Procesar archivo según tipo
    if (req.file.mimetype === "application/pdf") {
      console.log("📄 Procesando PDF...");
      texto = await extraerTextoPDF(filePath);
    } else if (req.file.mimetype === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
      console.log("📝 Procesando Word...");
      const result = await mammoth.extractRawText({ path: filePath });
      texto = result.value;
    } else {
      fs.unlinkSync(filePath);
      return res.status(400).json({
        error: "Solo se aceptan archivos Word (.docx) o PDF (.pdf)"
      });
    }

    if (!texto || texto.trim().length < 50) {
      fs.unlinkSync(filePath);
      return res.status(400).json({ error: "El documento no tiene suficiente texto" });
    }

    // Generar preguntas
    const apiKey = process.env.GROQ_API_KEY;
    const preguntas = await generarPreguntas(texto, numPreguntas, apiKey);

    // Subir archivo a Supabase Storage
    const { ruta } = await subirArchivoASupabase(userId, filePath, req.file.originalname);

    // Guardar en base de datos
    const archivoId = await guardarArchivoEnBD(userId, req.file.originalname, ruta, preguntas);

    // Eliminar archivo temporal
    fs.unlinkSync(filePath);
    filePath = null;

    console.log("✅ Proceso completado");

    res.json({ 
      preguntas,
      archivoId,
      nombreArchivo: req.file.originalname,
      mensaje: "Archivo guardado exitosamente"
    });

  } catch (error) {
    console.error("Error:", error);
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    res.status(500).json({ error: "Error procesando el archivo: " + error.message });
  }
});

// ============================================
// RUTAS PARA ARCHIVOS GUARDADOS
// ============================================

// Listar archivos del usuario
app.get("/api/archivos/:userId", async (req, res) => {
  try {
    const userId = req.params.userId;
    console.log('📂 Buscando archivos del usuario:', userId);
    
    const { data: archivos, error } = await supabase
      .from('archivos')
      .select('*')
      .eq('user_id', userId)
      .order('fecha_subida', { ascending: false });

    if (error) {
      console.error('❌ Error en Supabase:', error);
      throw error;
    }

    console.log(`✅ Encontrados ${archivos?.length || 0} archivos`);
    res.json({ archivos: archivos || [] });
    
  } catch (error) {
    console.error('❌ Error al obtener archivos:', error);
    res.status(500).json({ error: 'Error al obtener archivos: ' + error.message });
  }
});

// Obtener archivo específico con preguntas
app.get("/api/archivo/:id", async (req, res) => {
  try {
    const archivoId = req.params.id;
    console.log('📖 Buscando archivo:', archivoId);
    
    const { data: archivo, error } = await supabase
      .from('archivos')
      .select('*')
      .eq('id', archivoId)
      .single();

    if (error) {
      console.error('❌ Error buscando archivo:', error);
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }

    if (!archivo) {
      console.log('❌ Archivo no existe');
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }

    console.log('✅ Archivo encontrado:', archivo.nombre_original);

    const { data: cache, error: cacheError } = await supabase
      .from('preguntas_cache')
      .select('preguntas')
      .eq('archivo_id', archivoId)
      .single();

    if (cacheError) {
      console.error('❌ Error obteniendo preguntas:', cacheError);
      return res.status(404).json({ error: 'No se encontraron preguntas para este archivo' });
    }

    console.log(`✅ Preguntas encontradas: ${cache?.preguntas?.length || 0}`);

    // Incrementar contador
    await supabase
      .from('archivos')
      .update({ veces_usado: archivo.veces_usado + 1 })
      .eq('id', archivoId);

    res.json({
      archivoId: archivo.id,
      nombreArchivo: archivo.nombre_original,
      preguntas: cache?.preguntas || []
    });

  } catch (error) {
    console.error('❌ Error al obtener archivo:', error);
    res.status(500).json({ error: 'Error al obtener archivo: ' + error.message });
  }
});

// Eliminar archivo
app.delete("/api/archivos/:id", async (req, res) => {
  try {
    const { data: archivo } = await supabase
      .from('archivos')
      .select('*')
      .eq('id', req.params.id)
      .single();

    if (!archivo) {
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }

    await eliminarArchivoDeSupabase(archivo.ruta_storage);

    const { error } = await supabase
      .from('archivos')
      .delete()
      .eq('id', req.params.id);

    if (error) throw error;

    res.json({ mensaje: 'Archivo eliminado exitosamente' });
  } catch (error) {
    console.error('Error:', error);
    res.status(500).json({ error: 'Error al eliminar archivo' });
  }
});

// ============================================
// GENERAR PREGUNTAS
// ============================================
async function generarPreguntas(texto, cantidad, apiKey) {
  const prompt = `Genera ${cantidad} preguntas de opción múltiple sobre el siguiente texto.

IMPORTANTE: Responde SOLO con JSON, sin texto adicional ni formato markdown.

Formato requerido:
[
  {
    "pregunta": "Texto de la pregunta",
    "opciones": ["Opción 1", "Opción 2", "Opción 3", "Opción 4"],
    "correcta": 0
  }
]

Reglas:
- Exactamente 4 opciones por pregunta
- "correcta" debe ser 0, 1, 2 o 3
- Solo JSON, sin \`\`\`json ni explicaciones

TEXTO:
${texto.substring(0, 12000)}`;

  try {
    const groq = new Groq({ apiKey });

    const completion = await groq.chat.completions.create({
      model: "llama-3.3-70b-versatile",
      messages: [
        { role: "system", content: "Eres un generador de preguntas. Respondes únicamente con JSON válido." },
        { role: "user", content: prompt }
      ],
      temperature: 0.4,
      max_tokens: 4000
    });

    let contenido = completion.choices[0].message.content.trim();
    contenido = contenido.replace(/```json\n?/gi, "").replace(/```\n?/g, "").trim();
    
    const match = contenido.match(/\[[\s\S]*\]/);
    if (match) contenido = match[0];

    const preguntas = JSON.parse(contenido);
    
    const validas = preguntas.filter(p =>
      p.pregunta &&
      Array.isArray(p.opciones) &&
      p.opciones.length === 4 &&
      typeof p.correcta === "number" &&
      p.correcta >= 0 &&
      p.correcta <= 3
    );

    return validas.slice(0, cantidad);
  } catch (error) {
    throw new Error("No se pudieron generar las preguntas: " + error.message);
  }
}

// ============================================
// RUTAS BÁSICAS
// ============================================

app.get("/api/health", (req, res) => {
  res.json({ 
    status: 'ok',
    timestamp: new Date().toISOString(),
    supabase: !!process.env.SUPABASE_URL
  });
});

app.get("/api/test", (req, res) => {
  res.json({
    mensaje: "Servidor funcionando correctamente",
    apiKey: !!process.env.GROQ_API_KEY,
    formatosAceptados: [".docx", ".pdf"],
    limiteArchivo: "15MB",
    timestamp: new Date().toISOString()
  });
});

app.get("/", (req, res) => {
  res.redirect('/index.html');
});

// ============================================
// INICIAR SERVIDOR
// ============================================
app.listen(PORT, () => {
  console.log("\n" + "=".repeat(60));
  console.log("🚀 SERVIDOR INICIADO");
  console.log(`📍 URL: http://localhost:${PORT}`);
  console.log(`📦 Supabase: ${process.env.SUPABASE_URL ? '✅' : '❌'}`);
  console.log(`📄 Formatos: .docx y .pdf`);
  console.log(`⚖️  Límite: 15MB por archivo`);
  console.log("=".repeat(60) + "\n");
});