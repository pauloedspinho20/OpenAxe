// Runs before the page's own scripts and defines window['openAxe.<method>'] for
// every method in packages/shared/bridge/methods.cpp. MainActivity fills
// in their names below, so there is no list to keep in step here.
//
// openAxeNative is the message channel MainActivity adds. Out: {id, method, args}
// as JSON. Back: "<id>\n<result as JSON>", so a big result is parsed only once.
;(function () {
  var native = window.openAxeNative
  if (!native || window !== window.top || window.openAxe) return
  var methods = __METHODS__
  var pending = new Map()
  var nextId = 1

  native.onmessage = function (event) {
    var split = event.data.indexOf('\n')
    var id = Number(event.data.slice(0, split))
    var call = pending.get(id)
    if (!call) return
    pending.delete(id)
    try {
      call.resolve(JSON.parse(event.data.slice(split + 1)))
    } catch (error) {
      call.reject(error)
    }
  }

  window.openAxe = { shell: 'mobile' }
  methods.forEach(function (method) {
    window[method] = function () {
      var args = Array.prototype.slice.call(arguments)
      return new Promise(function (resolve, reject) {
        var id = nextId++
        var message = JSON.stringify({ id: id, method: method, args: args })
        pending.set(id, { resolve: resolve, reject: reject })
        native.postMessage(message)
      })
    }
  })
})()
