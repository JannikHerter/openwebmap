package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.model.CarFuel
import org.openwebmap.app.core.model.ChargerFilter
import org.openwebmap.app.core.model.EvPlug
import org.openwebmap.app.core.model.OwnVehicle
import org.openwebmap.app.core.model.TRUCK_HEIGHT
import org.openwebmap.app.core.model.TRUCK_WEIGHT
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.anyVehicle
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.data.Prefs
import kotlin.math.roundToInt

/** Which vehicle: one of the user's own, or any of a kind (web: OwnVehicles.tsx `VehicleField`). */
@Composable
internal fun VehicleChip(vm: AppViewModel, prefs: Prefs) {
    val o = prefs.routeOptions
    val own = prefs.vehicle
    var editing by remember { mutableStateOf<OwnVehicle?>(null) }
    val choices = prefs.vehicles.map { it.id to it.name } +
        Vehicle.entries.map { it.name to stringResource(it.label) } +
        listOfNotNull(own?.let { "change" to stringResource(R.string.changeVehicle, it.name) }, "add" to stringResource(R.string.addVehicle))
    ChoiceChip(own?.name ?: stringResource(o.vehicle.label), own != null || o.vehicle != Vehicle.CAR, choices, "vehicle") { key ->
        when (key) {
            "change" -> editing = own
            // starts from what is set now, so that nothing has to be typed twice
            "add" -> editing = OwnVehicle(
                id = "v" + System.currentTimeMillis().toString(36), kind = o.vehicle, fuel = prefs.carFuel.takeUnless { o.evRangeKm > 0 },
                rangeKm = o.evRangeKm, batteryKwh = o.evBatteryKwh, maxKw = o.evMaxKw, plugs = o.evPlugs, heightM = o.truckHeightM ?: 0.0, weightT = o.truckWeightT ?: 0.0,
            )
            else -> prefs.vehicles.firstOrNull { it.id == key }?.let { vm.chooseVehicle(it, o) }
                ?: vm.setOptions(o.anyVehicle(Vehicle.valueOf(key)))
        }
    }
    editing?.let { vehicle ->
        VehicleDialog(
            vehicle, prefs.distanceUnits,
            onSave = { vm.saveVehicle(it, o) },
            onDelete = if (vehicle in prefs.vehicles) ({ vm.deleteVehicle(vehicle, o) }) else null,
            onDismiss = { editing = null },
        )
    }
}

internal val ChargerFilter.label: Int
    get() = when (this) {
        ChargerFilter.TYPE2 -> R.string.plugType2
        ChargerFilter.CCS -> R.string.plugCcs
        ChargerFilter.CHADEMO -> R.string.plugChademo
        ChargerFilter.FAST -> R.string.chargerFast
    }

private fun parse(text: String) = text.trim().replace(',', '.').toDoubleOrNull()

/** Empty stays "not known" (0) where the driver may not know it. */
private fun parseOptional(text: String, range: ClosedFloatingPointRange<Double>) =
    if (text.isBlank()) 0.0 else parse(text)?.takeIf { it in range }

private fun shown(v: Double) = if (v > 0) number(v) else ""

@Composable
private fun VehicleDialog(vehicle: OwnVehicle, units: DistanceUnits, onSave: (OwnVehicle) -> Unit, onDelete: (() -> Unit)?, onDismiss: () -> Unit) {
    var name by remember { mutableStateOf(vehicle.name) }
    var kind by remember { mutableStateOf(vehicle.kind) }
    var fuel by remember { mutableStateOf(vehicle.fuel) }
    var plugs by remember { mutableStateOf(vehicle.plugs) }
    val rangeBefore = (vehicle.rangeKm / units.kmPerUnit).roundToInt()
    var range by remember { mutableStateOf(shown(rangeBefore.toDouble())) }
    var battery by remember { mutableStateOf(shown(vehicle.batteryKwh)) }
    var maxKw by remember { mutableStateOf(shown(vehicle.maxKw)) }
    var height by remember { mutableStateOf(shown(vehicle.heightM)) }
    var weight by remember { mutableStateOf(shown(vehicle.weightT)) }
    val limits = (50 / units.kmPerUnit).roundToInt()..(1000 / units.kmPerUnit).roundToInt()

    val edited = vehicle.copy(name = name.trim(), kind = kind, fuel = fuel)
    // null: a field needs correcting
    val valid: OwnVehicle? = if (name.isBlank()) null else when {
        edited.electric -> {
            val typed = range.trim().toIntOrNull()?.takeIf { it in limits }
            val kwh = parseOptional(battery, 5.0..300.0)
            val kw = parseOptional(maxKw, 2.0..1000.0)
            if (typed == null || kwh == null || kw == null || plugs.isEmpty()) null else edited.copy(
                // the shown, rounded miles again keep the exact range
                rangeKm = if (typed == rangeBefore) vehicle.rangeKm else (typed * units.kmPerUnit).roundToInt(),
                batteryKwh = kwh, maxKw = kw, plugs = plugs,
            )
        }
        kind == Vehicle.TRUCK -> {
            val h = parse(height)?.takeIf { it in TRUCK_HEIGHT }
            val w = parse(weight)?.takeIf { it in TRUCK_WEIGHT }
            if (h == null || w == null) null else edited.copy(heightM = h, weightT = w)
        }
        else -> edited
    }

    @Composable
    fun field(label: String, value: String, tag: String, hint: String? = null, keyboard: KeyboardType = KeyboardType.Decimal, onChange: (String) -> Unit) =
        OutlinedTextField(
            value, onChange, Modifier.fillMaxWidth().testTag(tag),
            label = { Text(label) },
            singleLine = true,
            supportingText = hint?.let { { Text(it) } },
            keyboardOptions = KeyboardOptions(keyboardType = keyboard),
        )

    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("vehicleDialog"),
        title = { Text(stringResource(R.string.ownVehicle)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.vehicleOnDevice), style = MaterialTheme.typography.bodySmall)
                field(stringResource(R.string.vehicleName), name, "vehicleName", keyboard = KeyboardType.Text) { name = it.take(40) }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ChoiceChip(stringResource(kind.label), true, Vehicle.entries.map { it to stringResource(it.label) }, "vehicleKind") { kind = it }
                    if (kind == Vehicle.CAR) ChoiceChip<CarFuel?>(
                        stringResource(R.string.carEngine, stringResource(fuel?.label ?: R.string.engineElectric)), true,
                        CarFuel.entries.map { it to stringResource(it.label) } + (null to stringResource(R.string.engineElectric)),
                        "vehicleEngine",
                    ) { fuel = it }
                }
                if (edited.electric) {
                    field(stringResource(R.string.evRange, units.symbol), range, "vehicleRange", "${limits.first}–${limits.last}") { range = it }
                    val optional = stringResource(R.string.optional)
                    field("${stringResource(R.string.evBattery)} $optional", battery, "vehicleBattery") { battery = it }
                    field("${stringResource(R.string.evMaxKw)} $optional", maxKw, "vehicleMaxKw") { maxKw = it }
                    Text(stringResource(R.string.evPlugs), style = MaterialTheme.typography.bodyMedium)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (plug in EvPlug.entries) FilterChip(
                            plug in plugs,
                            { plugs = if (plug in plugs) plugs - plug else plugs + plug },
                            { Text(stringResource(plug.filter.label)) },
                            Modifier.testTag("vehiclePlug-$plug"),
                        )
                    }
                }
                if (kind == Vehicle.TRUCK) {
                    field(stringResource(R.string.truckHeight), height, "vehicleHeight", "1.5–5") { height = it }
                    field(stringResource(R.string.truckWeight), weight, "vehicleWeight", "2–60") { weight = it }
                }
                if (onDelete != null) TextButton({
                    onDelete()
                    onDismiss()
                }, Modifier.testTag("vehicleDelete")) { Text(stringResource(R.string.deleteVehicle), color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            TextButton({
                valid?.let(onSave)
                onDismiss()
            }, enabled = valid != null, modifier = Modifier.testTag("vehicleSave")) { Text(stringResource(R.string.save)) }
        },
        dismissButton = { TextButton(onDismiss) { Text(stringResource(android.R.string.cancel)) } },
    )
}
