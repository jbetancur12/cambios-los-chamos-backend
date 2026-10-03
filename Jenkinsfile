// Deploy de Cambios Los Chamos (backend + frontend), orquestado desde Jenkins en el propio VPS.
//
// Jenkins NO tiene acceso libre al servidor: solo puede ejecutar, con sudo, los scripts fijos de
// /usr/local/bin que lista deploy/jenkins/jenkins-deploy.sudoers.
// Guía de instalación y uso: deploy/jenkins/SETUP.md

// El frontend solo hace build (no reinicia nada); el backend migra la base y reinicia PM2.
def desplegaBackend() { return params.QUE_DESPLEGAR != 'solo frontend' }

pipeline {
  agent any

  options {
    timestamps()
    disableConcurrentBuilds()
    timeout(time: 6, unit: 'HOURS')
    buildDiscarder(logRotator(numToKeepStr: '50'))
  }

  parameters {
    choice(
      name: 'QUE_DESPLEGAR',
      choices: ['backend y frontend', 'solo backend', 'solo frontend'],
      description: 'Qué se despliega. Si es backend y frontend, va primero el backend (como deploy-all.sh)'
    )
    string(
      name: 'HORA',
      defaultValue: '',
      description: 'Hora de Colombia en formato HH:MM (24 h). Vacío = ahora. Si ya pasó hoy, se programa para mañana'
    )
    booleanParam(
      name: 'RESPALDO',
      defaultValue: true,
      description: 'Hacer pg_dump de la base justo antes de desplegar el backend'
    )
    booleanParam(
      name: 'SOLO_REVISAR',
      defaultValue: false,
      description: 'Solo mostrar qué se desplegaría (commits y migraciones nuevas) sin tocar nada'
    )
    string(
      name: 'HEALTH_URL',
      defaultValue: 'https://app.cambiosloschamo.com/api/health',
      description: 'Health del backend: debe responder 200 con "status":"ok" en el cuerpo (no basta el código: /health sin /api devuelve el HTML del frontend)'
    )
  }

  stages {
    stage('Validar parámetros') {
      steps {
        script {
          def hora = params.HORA?.trim()
          if (hora && !(hora ==~ /^([01]\d|2[0-3]):[0-5]\d$/)) {
            error("HORA inválida: '${hora}'. Usa HH:MM en 24 horas, por ejemplo 02:30")
          }
          // HEALTH_URL se usa dentro de un comando de shell: solo se aceptan URLs http(s) sencillas
          if (!(params.HEALTH_URL ==~ /^https?:\/\/[A-Za-z0-9.\/:_?=&%-]+$/)) {
            error("HEALTH_URL inválida: '${params.HEALTH_URL}'")
          }
          echo "Desplegar: ${params.QUE_DESPLEGAR} | hora: ${hora ?: 'ahora'} | respaldo: ${params.RESPALDO} | solo revisar: ${params.SOLO_REVISAR}"
        }
      }
    }

    stage('Revisar cambios pendientes') {
      steps {
        // Hace git fetch (no cambia lo que está corriendo) y muestra commits y archivos de migración nuevos.
        sh 'sudo /usr/local/bin/preview-deploy.sh'
        script {
          env.MIGRACIONES_NUEVAS = sh(
            returnStdout: true,
            script: 'sudo /usr/local/bin/preview-deploy.sh migrations-count'
          ).trim()
          echo "Migraciones nuevas del backend: ${env.MIGRACIONES_NUEVAS}"
        }
      }
    }

    stage('Aprobar migraciones') {
      when {
        allOf {
          expression { !params.SOLO_REVISAR }
          expression { desplegaBackend() }
          expression { env.MIGRACIONES_NUEVAS != '0' }
        }
      }
      steps {
        timeout(time: 1, unit: 'HOURS') {
          input(
            message: "Se aplicarán ${env.MIGRACIONES_NUEVAS} migración(es) en producción. ¿Continuar?",
            ok: 'Sí, desplegar'
          )
        }
      }
    }

    stage('Esperar hasta la hora') {
      when {
        allOf {
          expression { !params.SOLO_REVISAR }
          expression { (params.HORA ?: '').trim().length() > 0 }
        }
      }
      steps {
        script {
          def segundos = 0
          withEnv(["HORA=${params.HORA.trim()}"]) {
            segundos = sh(returnStdout: true, script: '''
              export TZ=America/Bogota
              ahora=$(date +%s)
              objetivo=$(date -d "today $HORA" +%s)
              if [ "$objetivo" -le "$ahora" ]; then objetivo=$(date -d "tomorrow $HORA" +%s); fi
              echo $((objetivo - ahora))
            ''').trim().toInteger()
          }
          echo "Esperando ${segundos} segundos hasta las ${params.HORA} (hora de Colombia). Puedes cancelar el build mientras tanto."
          sleep(time: segundos, unit: 'SECONDS')
        }
      }
    }

    stage('Respaldo de la base') {
      when {
        allOf {
          expression { !params.SOLO_REVISAR }
          expression { params.RESPALDO }
          expression { desplegaBackend() }
        }
      }
      steps {
        sh 'sudo /usr/local/bin/predeploy-backup.sh'
      }
    }

    stage('Desplegar') {
      when { expression { !params.SOLO_REVISAR } }
      steps {
        script {
          switch (params.QUE_DESPLEGAR) {
            case 'solo backend':
              sh 'sudo /usr/local/bin/deploy-backend.sh'
              break
            case 'solo frontend':
              sh 'sudo /usr/local/bin/deploy-frontend.sh'
              break
            default:
              sh 'sudo /usr/local/bin/deploy-all.sh'
          }
        }
      }
    }

    stage('Verificar backend') {
      when {
        allOf {
          expression { !params.SOLO_REVISAR }
          expression { desplegaBackend() }
        }
      }
      steps {
        retry(5) {
          sleep(time: 6, unit: 'SECONDS')
          // Se exige el JSON del backend, no solo HTTP 200: Nginx devuelve 200 con el HTML del frontend en rutas que no existen
          sh "curl -fsS --max-time 10 '${params.HEALTH_URL}' | grep -q '\"status\":\"ok\"'"
        }
        echo 'El backend responde. Revisa también Cobranzas y Giros en la app.'
      }
    }
  }

  post {
    success {
      echo params.SOLO_REVISAR ? 'Revisión terminada: no se desplegó nada.' : 'Deploy completado.'
    }
    failure {
      echo 'El deploy falló. Si falló la migración no se aplicó ninguna (transacción única) y el backend sigue con el código anterior. Revisa el log de la etapa que falló.'
    }
  }
}
