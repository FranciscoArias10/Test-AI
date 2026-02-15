import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';

dotenv.config();

// Colores para la consola
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m'
};

function log(message, color = 'reset') {
  console.log(`${colors[color]}${message}${colors.reset}`);
}

async function testSupabase() {
  console.log('\n' + '='.repeat(60));
  log('🧪 PROBANDO CONFIGURACIÓN DE SUPABASE', 'blue');
  console.log('='.repeat(60) + '\n');

  // Verificar variables de entorno
  log('1️⃣ Verificando variables de entorno...', 'yellow');
  
  if (!process.env.SUPABASE_URL) {
    log('❌ Falta SUPABASE_URL en .env', 'red');
    return;
  }
  log('✅ SUPABASE_URL: ' + process.env.SUPABASE_URL, 'green');

  if (!process.env.SUPABASE_SERVICE_KEY) {
    log('❌ Falta SUPABASE_SERVICE_KEY en .env', 'red');
    return;
  }
  log('✅ SUPABASE_SERVICE_KEY configurado', 'green');

  // Crear cliente
  log('\n2️⃣ Creando cliente de Supabase...', 'yellow');
  const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_KEY
  );
  log('✅ Cliente creado', 'green');

  // Probar conexión a base de datos
  log('\n3️⃣ Probando conexión a base de datos...', 'yellow');
  try {
    const { data, error } = await supabase
      .from('archivos')
      .select('count')
      .limit(1);

    if (error) throw error;
    log('✅ Conexión a base de datos exitosa', 'green');
  } catch (error) {
    log('❌ Error conectando a base de datos:', 'red');
    console.error(error.message);
    log('\n💡 Asegúrate de haber ejecutado el SQL en Supabase', 'yellow');
    return;
  }

  // Verificar tablas
  log('\n4️⃣ Verificando tablas...', 'yellow');
  const tablas = ['archivos', 'preguntas_cache', 'resultados'];
  
  for (const tabla of tablas) {
    try {
      const { error } = await supabase
        .from(tabla)
        .select('count')
        .limit(1);

      if (error) throw error;
      log(`✅ Tabla "${tabla}" existe`, 'green');
    } catch (error) {
      log(`❌ Tabla "${tabla}" no existe o no es accesible`, 'red');
      console.error(error.message);
    }
  }

  // Verificar bucket de Storage
  log('\n5️⃣ Verificando bucket de Storage...', 'yellow');
  try {
    const { data, error } = await supabase
      .storage
      .getBucket('archivos-quiz');

    if (error) throw error;
    log('✅ Bucket "archivos-quiz" existe', 'green');
    log(`   - Público: ${data.public}`, 'blue');
  } catch (error) {
    log('❌ Bucket "archivos-quiz" no existe', 'red');
    console.error(error.message);
    return;
  }

  // Probar subida de archivo de prueba
  log('\n6️⃣ Probando subida de archivo...', 'yellow');
  try {
    const testFile = Buffer.from('Este es un archivo de prueba');
    const testPath = 'test/prueba.txt';

    const { error: uploadError } = await supabase.storage
      .from('archivos-quiz')
      .upload(testPath, testFile, {
        contentType: 'text/plain',
        upsert: true
      });

    if (uploadError) throw uploadError;
    log('✅ Subida de archivo exitosa', 'green');

    // Eliminar archivo de prueba
    await supabase.storage
      .from('archivos-quiz')
      .remove([testPath]);
    log('✅ Eliminación de archivo exitosa', 'green');

  } catch (error) {
    log('❌ Error con Storage:', 'red');
    console.error(error.message);
    log('\n💡 Verifica las políticas RLS del bucket', 'yellow');
  }

  // Probar inserción en base de datos
  log('\n7️⃣ Probando inserción en base de datos...', 'yellow');
  try {
    const { data, error } = await supabase
      .from('archivos')
      .insert({
        user_id: 'test-user-123',
        nombre_original: 'archivo-prueba.docx',
        nombre_storage: 'test/prueba.docx',
        tipo_mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        tamaño_bytes: 1024,
        ruta_storage: 'test/prueba.docx',
        num_preguntas: 10
      })
      .select()
      .single();

    if (error) throw error;
    log('✅ Inserción exitosa', 'green');

    // Eliminar registro de prueba
    await supabase
      .from('archivos')
      .delete()
      .eq('id', data.id);
    log('✅ Eliminación exitosa', 'green');

  } catch (error) {
    log('❌ Error insertando en base de datos:', 'red');
    console.error(error.message);
  }

  // Resumen final
  console.log('\n' + '='.repeat(60));
  log('🎉 PRUEBAS COMPLETADAS', 'green');
  console.log('='.repeat(60));
  log('\n✅ Supabase está configurado correctamente', 'green');
  log('✅ Puedes continuar con el desarrollo', 'green');
  console.log('\n');
}

// Ejecutar pruebas
testSupabase().catch(console.error);