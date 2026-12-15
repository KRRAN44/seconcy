const fs = require('fs')
const path = require('path')
const { leerActividad, actualizarActividad } = require('../actividad')
const { consola, whatsapp } = require('../decoracion')

const CONTENIDO = path.join(__dirname, '..', 'contenido', 'contenido.txt')
const leerMensaje = () => fs.readFileSync(CONTENIDO, 'utf8')

const RUTA_JSON = path.join(__dirname, '..', 'JSON', 'miembros.json')
const REVISION_MS = 2000
const PAUSA_ENTRE_ENVIOS_MS = 3000

let timer = null
let ocupado = false
let sockActual = null
let chatOrigen = null

const yaEnviados = new Set(leerActividad().envio?.enviados || [])

const log = (detalle, correcto = true) => consola('$202', detalle, correcto)
const dormir = ms => new Promise(r => setTimeout(r, ms))

function contarPendientes() {
  try {
    return leerNumeros().filter(numero => !yaEnviados.has(numero)).length
  } catch {
    return null
  }
}

function detallePendientes(cantidad) {
  return cantidad === null
    ? 'total de destinatarios no disponible'
    : `${cantidad} destinatarios, aprox. ${estimarDuracion(cantidad)}`
}

function estimarDuracion(cantidad) {
  const segundos = Math.ceil(cantidad * PAUSA_ENTRE_ENVIOS_MS / 1000)
  if (segundos < 60) return `${segundos} s`
  const minutos = Math.floor(segundos / 60)
  const resto = segundos % 60
  return resto ? `${minutos} min ${resto} s` : `${minutos} min`
}

function guardarEstado(parche) {
  try {
    actualizarActividad(actividad => ({
      ...actividad,
      envio: { ...(actividad.envio || {}), ...parche }
    }))
  } catch (error) {
    log(`no se pudo guardar actividad.json: ${error.message}`, false)
  }
}

function conexionCaida(error) {
  return error?.output?.statusCode === 428 || /connection closed|not connected/i.test(error?.message || '')
}

function leerNumeros() {
  const data = JSON.parse(fs.readFileSync(RUTA_JSON, 'utf8'))
  const listas = Array.isArray(data) ? [data] : Object.values(data)
  const numeros = []
  for (const lista of listas) {
    if (!Array.isArray(lista)) continue
    for (const valor of lista) {
      if (typeof valor === 'string' && valor.endsWith('@s.whatsapp.net')) numeros.push(valor)
    }
  }
  return [...new Set(numeros)]
}

async function borrarChat(sock, jid, enviado) {
  try {
    await sock.chatModify({
      delete: true,
      lastMessages: [{
        key: enviado.key,
        messageTimestamp: enviado.messageTimestamp
      }]
    }, jid)
    log(`chat borrado: ${jid}`)
  } catch (error) {
    log(`no se pudo borrar el chat ${jid}: ${error.message}`, false)
  }
}

async function revisar() {
  if (ocupado) return
  ocupado = true
  try {
    let numeros
    try {
      numeros = leerNumeros()
    } catch (error) {
      log(`no se pudo leer miembros.json: ${error.message}`, false)
      return
    }
    const nuevos = numeros.filter(n => !yaEnviados.has(n))
    for (const jid of nuevos) {
      if (!timer) break
      const sock = sockActual
      if (!sock) break
      log(`destinatario detectado: ${jid}`)
      try {
        log(`enviando mensaje a ${jid}`)
        const enviado = await sock.sendMessage(jid, { text: leerMensaje() })
        yaEnviados.add(jid)
        guardarEstado({ enviados: [...yaEnviados] })
        log(`mensaje enviado a ${jid}`)

        if (chatOrigen) {
          try {
            await sockActual.sendMessage(chatOrigen, { text: whatsapp('🐲', `Mensaje enviado; destino ${jid}`) })
          } catch (e) {
            log(`no se pudo avisar en el chat de origen: ${e.message}`, false)
          }
        }

        await borrarChat(sock, jid, enviado)
      } catch (error) {
        if (conexionCaida(error)) {
          log(`conexión caída al enviar a ${jid}; se reintentará al reconectar`, false)
          break
        }
        yaEnviados.add(jid)
        guardarEstado({ enviados: [...yaEnviados] })
        log(`error enviando a ${jid}: ${error.message}`, false)
      }
      await dormir(PAUSA_ENTRE_ENVIOS_MS)
    }
  } finally {
    ocupado = false
  }
}

function iniciar(sock, jid) {
  sockActual = sock
  if (jid) chatOrigen = jid
  if (timer) return false
  timer = setInterval(revisar, REVISION_MS)
  guardarEstado({ activo: true, jid: chatOrigen })
  revisar()
  return true
}

function detener() {
  if (!timer) return false
  clearInterval(timer)
  timer = null
  chatOrigen = null
  guardarEstado({ activo: false, detenidoEn: new Date().toISOString() })
  return true
}

module.exports = {
  name: '202',
  isActive: () => Boolean(timer),
  detener,

  async reanudar({ sock }) {
    sockActual = sock
    if (timer) {
      log('reconectado; envío activo con el socket nuevo')
      revisar()
      return
    }
    const envio = leerActividad().envio
    if (!envio?.activo) {
      log('sin envío pendiente para reanudar')
      return
    }
    const pendientes = contarPendientes()
    log(`reanuda desde actividad.json; ${detallePendientes(pendientes)}`)
    iniciar(sock, envio.jid)
  },

  async execute({ sock, message, jid }) {
    const quien = message?.key?.participant || message?.key?.remoteJid || 'reinicio automático'
    log(`recibido de ${quien}`)
    const opciones = message ? { quoted: message } : undefined
    const avisar = texto => message ? sock.sendMessage(jid, { text: texto }, opciones) : null

    if (!iniciar(sock, jid)) {
      const pendientes = contarPendientes()
      log(`ya estaba activo; ${detallePendientes(pendientes)}`)
      await avisar(whatsapp('🍒', `$202 ya está activo; ${pendientes === null ? 'destinatarios no disponibles' : `${pendientes} pendientes`}`))
      return
    }
    guardarEstado({ activadoEn: new Date().toISOString() })
    const pendientes = contarPendientes()
    log(`activo; ${detallePendientes(pendientes)}`)
    await avisar(whatsapp('🛰️', `$202 activo; ${detallePendientes(pendientes)}`))
  }
}
