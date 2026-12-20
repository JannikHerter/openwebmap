package org.openwebmap.app.data

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.routeFixture
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList

class LaneRequestsTest {
    @Test
    fun `only navigation lanes prefer a smaller trace and an old gateway can ignore it`() {
        val requests = CopyOnWriteArrayList<String?>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/maps/api/route/trace_route") { exchange ->
            exchange.use {
                requests.add(it.requestHeaders.getFirst("Prefer"))
                it.requestBody.readBytes()
                val body = fixture(if (requests.size == 1) "trace/koeln-car-lanes.json" else "route/koeln-car.json").toByteArray()
                it.sendResponseHeaders(200, body.size.toLong())
                it.responseBody.write(body)
            }
        }
        server.start()
        try {
            val api = OkHttpApi { "http://127.0.0.1:${server.address.port}/maps" }
            val router = Router(api, { "de-DE" }, arriveAtStop = { "Stop $it" })
            val route = routeFixture("route/koeln-car.json")
            runBlocking {
                assertEquals(setOf(3, 4, 5, 7), router.lanes(route).keys)
                router.liveTimeS(route.shape, TravelMode.CAR, RouteOptions())
                router.trackRoute(route.shape, TravelMode.CAR, RouteOptions())
            }
            assertEquals(listOf("owm-lanes", null, null), requests)
        } finally {
            server.stop(0)
        }
    }
}
